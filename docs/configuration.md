# dsh-cron — configuration and reference

Technical reference for `@aiwayds/dsh-cron`: settings, tool surface, command surface, persistence, and boundaries. The [README](../README.md) stays high-level; everything operational lives here. Chinese version: [configuration.zh.md](./configuration.zh.md).

Design docs: [CONTEXT.md](../CONTEXT.md) (glossary) and [docs/adr/](../docs/adr) (decision records, ADR 0001–0010).

## Requirements

- A dsh host in the 0.3.0-rc line — peer dependencies `@deepseek-ai/dsh-* >=0.3.0-rc.1 <0.4.0` (pinned in `package.json`; the version range is not floated across dist-tags).
- Node `^24.22.3 || >=26.13.1`.

## Install / uninstall

```bash
dsh plugin --profile tui add @aiwayds/dsh-cron      # install
dsh plugin --profile tui remove @aiwayds/dsh-cron   # uninstall
```

After installing, add the package to the profile's `dsh.profile.bundles` (after `@deepseek-ai/dsh-base`) and restart the profile. On uninstall the host reconciles the profile automatically: the `dsh.profile.bundles` entry is spliced and the plugin's patch layer drops — schedules stop firing, and the bundled `dsh-cron-config` skill disappears from the registry with the plugin.

What stays on disk after uninstall, on purpose (deleting data is destructive, and a reinstall rehydrates it):

- `<dsh home>/storages/cron/<id>.json` — active tasks with their fire records, including validity windows.
- `<dsh home>/storages/cron/_history.json` — the capped archive of ended tasks.

To purge the task data too: `rm -r ~/.dsh/storages/cron`. Reinstall semantics follow [ADR 0002](../docs/adr/0002-skip-missed-occurrences.md): occurrences that came due while the plugin was away are skipped and logged, never delivered late; a one-shot missed in downtime is archived as `missed`.

Legacy note: releases before 0.2.0 documented a manual skill copy (`cp -r skill/cron $DSH_HOME/skills/`). That copy is obsolete — the skill now mounts through the provider registry. Delete a stale `$DSH_HOME/skills/cron` directory if you made one, or it shadows the packaged guide.

## Settings (`dsh-cron` entry in the profile patch)

Plugin settings live in the profile patch (`~/.dsh/profiles/<profile>/cordis.patch.yml`) under the `dsh-cron` entry. Since dsh 0.1.7 the legacy `settings.yaml` is imported once at boot and renamed `settings.yaml.imported`.

| Key | Default | Meaning |
| --- | ------- | ------- |
| `fireHistoryLimit` | `7` | Fire records kept per task (oldest evicted). |
| `historyLimit` | `50` | Archived tasks kept in `_history.json`. |
| `tickIntervalMs` | `15000` | Scheduler tick period. |
| `storageDir` | `""` (empty) | Storage override; empty = `<dsh home>/storages/cron`. |

All four keys are volatile (settings-page editable, read live per tick); `storageDir` and `tickIntervalMs` are read at plugin mount, so changes there apply after a restart.

Upgrading from a pre-0.1.7 install: a top-level `cron:` section in the old `settings.yaml` (which the host renames to `settings.yaml.imported` after its one-shot import — the section name does not match this plugin's entry id) is migrated once at the next plugin boot. Keys whose legacy value differs from the current effective value are written into the `dsh-cron` entry automatically; the pass is recorded in the audit marker `<dsh home>/storages/dsh-cron/legacy-import.json`. A present marker means the migration never re-runs; a failed write retries on the next boot.

## Tool reference

Registered on every top-level runtime agent; every task records `createdBy`. Delegated child sessions are refused at creation — their sessions never receive fires.

| Tool | Purpose |
| ---- | ------- |
| `cron_create` | Create a task. Exactly one rule (`cron` \| `every_seconds`); recurring tasks require exactly one window bound (`max_duration_seconds` \| `end_at`). `attach` picks the bound session: `creator` (default) or `new` (dedicated). |
| `cron_list` | Active tasks with bound session, next-fire times, and retained fire records. |
| `cron_delete` | Delete and archive (status `cancelled`). Unknown ids return `deleted: false`. |
| `cron_report` | Backfill a fire's outcome (`completed` / `failed` + summary); one-shots archive on report. |

### Rule constraints (`cron_create`)

- Exactly one of `cron` or `every_seconds`. `every_seconds` must be a safe integer ≥ 60; the interval anchors at `start_at` and the first fire is one full interval in.
- Recurring tasks require exactly one of `max_duration_seconds` (positive integer, ≤ one year — 366 days, generous to leap days) or `end_at` (RFC 3339 string or epoch ms, in the future, within one year). There is no infinite cron.
- One-shot tasks (`recurring=false`) must omit the window and self-archive after their single fire.
- Optional `start_at` schedules the first anchor in the future (must be later than now).
- `attach`: `creator` (default) or `new`. `delivery_policy`: `followup` (default) or `steer`. `execution_mode`: `sub-agent` (default) or `self`.
- Task ids are 8-character hex strings returned by `cron_create`.
- A per-task IANA `time_zone` is a planned fast-follow ([ADR 0009](../docs/adr/0009-host-local-time-no-jitter.md)).

### Cron syntax

Standard 5 fields: `minute hour day-of-month month day-of-week`, with lists (`1,3,5`), ranges (`1-5`), steps (`*/2`), and month/day names (`jan`, `mon`). Evaluated in the **host's local time zone**.

## Agent usage (primary)

The LLM calls the tools directly. Humans just talk:

- "每 10 分钟检查一次 CI run 1234，最多查两小时，成功或失败就停" →
  `cron_create({ every_seconds: 600, prompt: "检查 CI run 1234，终态则 cron_delete 本任务并汇报", max_duration_seconds: 7200 })`
- "工作日每天早上 9 点生成周报，到年底为止" →
  `cron_create({ cron: "0 9 * * 1-5", prompt: "生成本周周报", end_at: "2026-12-31T23:59:59+08:00" })`
- "每小时看一眼磁盘，如果超过 90% 立刻插进来提醒我" →
  `cron_create({ cron: "0 * * * *", prompt: "检查磁盘使用率", delivery_policy: "steer", execution_mode: "self", max_duration_seconds: 86400 })`

Every fire arrives framed as `[CRON FIRE]` (injection-resistant framing), including the task id, the prompt, and for coalesced fires a `coalesced_count`.

## Human usage (`/cron`)

```
/cron list
/cron create "*/10 * * * *" "检查 CI run 1234，终态则删除本任务" --for=7200
/cron create "0 9 * * 1-5" "生成周报" --until=2026-12-31T23:59:59+08:00
/cron create "0 * * * *" "磁盘水位巡检" --new-session --for=2592000
/cron delete a1b2c3d4
/cron fires a1b2c3d4
/cron history 20
```

`/cron create "<cron|every=N>" "<prompt>"` flags: `--once`, `--steer`, `--self`, `--new-session`, `--for=<seconds>`, `--until=<iso>`, `--start=<iso>`. `--new-session` opens a dedicated session for the task instead of binding the conversation you ran the command in. `/cron history [N]` defaults to 10 entries (capped at `historyLimit`).

## Skill (model guidance) — installed by default

The npm tarball ships a `dsh-cron-config` skill (`skill/dsh-cron-config/SKILL.md`) that teaches the model when and how to use the tools (rule selection, window thinking, session binding, the deploy-monitor and watchdog patterns). It mounts automatically: the plugin registers it with the host's skill registry at boot (`ctx.skills` provider, bundled rank), so installing the plugin is the skill install — no file copy into `$DSH_HOME/skills`, and removing the plugin removes the skill with it, no residue. Say things like "每 10 分钟检查一次 CI" or "watch this deploy until it's done" in any top-level session and the model routes through the skill to `cron_create`.

## Persistence and lifecycle

The store is profile-level so bindings survive restarts; each task file records the one session it delivers to ([ADR 0001](../docs/adr/0001-profile-anchored-in-process-scheduler.md), [ADR 0010](../docs/adr/0010-session-anchored-delivery.md)):

```
$DSH_HOME/storages/cron/<8-hex-id>.json   # active tasks with their fire records
$DSH_HOME/storages/cron/_history.json     # capped archive of ended tasks
```

Writes are atomic (tmp + fsync + rename); corrupt files are skipped, never fatal.

Lifecycle follows the session (ADR 0010): a cold session (host restarted) is resumed on demand when a fire is due; a stopped session (archived with `stopActivity`) cancels its tasks; archiving a session that still holds cron tasks is refused until they stop.

## Limitations

- **Fires need a live profile**: dsh-cron is an in-process plugin by design ([ADR 0001](../docs/adr/0001-profile-anchored-in-process-scheduler.md); an MCP server cannot push). Nothing fires while dsh is not running, and downtime-accrued occurrences are skipped by policy. A cold session is resumed on demand when a fire is due, but only while the host process is up.
- **Delivery follows the bound session only** (ADR 0010): a task whose session is stopped skips until the session returns or is stopped-with-activity (which cancels the task). No reroute to another conversation, by design.
- **Sub-agent sessions neither create nor receive**: delegated child sessions are refused at `cron_create` and never resolve as delivery targets.
- **Host-local calendar time**: calendar rules read the host clock's zone; containers in UTC will shift wall-clock schedules ([ADR 0009](../docs/adr/0009-host-local-time-no-jitter.md)).
- **`self`-mode outcomes are best-effort**: nothing can force the model to call `cron_report`; sub-agent mode is the traceable default.
- **One steer per tick**: while a steer sits unconsumed in an inbox, later occurrences still submit once per tick rather than collapsing (dsh's inbox cannot be introspected from a plugin).

## Architecture

```
src/
  index.ts        plugin entry: settings, agent/created mount, /cron, tick loop, session lifecycle
  scheduler.ts    dsh-free tick engine (fires, coalescing, skip, expiry)
  attach.ts       session binding glue: target resolution, cold resume, dedicated sessions
  rule.ts         selector + validity-window validation, occurrence math
  cron-expr.ts    5-field cron parser + next-fire computation
  framing.ts      [CRON FIRE] model framing (injection-resistant)
  tools.ts        cron_create / cron_list / cron_delete / cron_report
  store.ts        per-id JSON task store + capped history (atomic writes)
  legacy-import.ts one-time `cron:` section migration (0.1.5 → 0.1.7) + audit marker
  types.ts        data model and clock seam
  paths.ts        dsh home resolution
test/             unit suites over the compiled lib (fake clocks/agents)
scripts/
  smoke-boot.mjs  real-host smoke: pack → scratch profile → boot
e2e/              podman suite: real dsh TUI in tmux driven against a scripted mock LLM
```

## E2E

`e2e/run-e2e.sh` builds a container image (Ubuntu + Node + a global dsh install + the packed plugin tarball) and drives the real TUI in tmux against an in-container mock OpenAI-compatible LLM — no credentials, fully deterministic, the same suite that gates CI. Scenarios: profile assembly, TUI boot, the self-mode chain (create → fire → `[CRON FIRE]` framing in a live turn → `cron_report` → store asserts `completed`), the sub-agent chain, and commands & expiry (`/cron list` / `/cron help`, window closes → archives as `expired`, `/cron delete` → archives as `cancelled`).

```bash
./e2e/run-e2e.sh                   # dev machine (uses registry mirrors)
CLEAN_NETWORK=1 ./e2e/run-e2e.sh   # CI-like network (official endpoints)
```

Ported from [@aiwayds/pi-kimi-cron](https://github.com/fan56/pi-kimi-cron) (itself ported from Kimi Code's cron module), redesigned for dsh's runtime — the deltas are recorded in [docs/adr/](../docs/adr).

## License

Licensed under the [Apache 2.0-NC License](../LICENSE) (identifier: LicenseRef-Apache-2.0-NC; NC = No Claude, not Non-Commercial). Source-available, not OSI-approved open source. The license text comes from [try-works/apachenc](https://github.com/try-works/apachenc) with its optional automated-agent notice removed. Copyright 2026 fan56.
