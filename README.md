<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-cron icon">

  # dsh-cron

  **Bounded cron jobs for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): real cron expressions and short intervals, delivered to exactly one bound session.**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-cron.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-cron)
  [![dsh plugin](https://img.shields.io/badge/dsh-plugin-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [English](README.md) | [简体中文](README.zh.md)
</div>

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-cron/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

## Why dsh-cron

`@deepseek-ai/dsh-schedule` covers session-scoped reminders (`after` / `at` / `every_seconds` with a 60-second floor), and its protocol accepts five-field cron rules as well. dsh-cron is the complement where it counts — **delivery discipline, not rule syntax**: a fire lands only in the session the task is bound to; every recurring task carries a **mandatory bounded window** and expires instead of running forever; and occurrences missed while dsh was down are **logged and skipped, never replayed**.

It is also an **independent, always-resident scheduler**: it registers its own cordis plugin and clock with no dependency on the official schedule bundle, so it works out of the box in every profile it is installed in — no opt-in toggle to hunt for after a host upgrade. The two can coexist: the official bundle keeps its session-scoped reminders, while dsh-cron owns the long-lived bounded jobs.

## Highlights

- **Bound to one session, never global.** Every task carries `attach`: `creator` (default) delivers every fire to the session that created the task; `new` opens a dedicated session for it. A fire whose session is stopped is never rerouted elsewhere — the occurrence skips.
- **No infinite cron.** Every recurring task carries a mandatory validity window (`max_duration_seconds` or `end_at`), capped at one year. On expiry it delivers one terminal `expired` fire and archives itself; one-shot tasks self-archive after their single fire.
- **Two rule shapes.** `cron` (standard 5-field expression, host-local time) or `every_seconds` (interval ≥ 60s, first fire one full interval in).
- **Skipped, never late.** Occurrences that came due while dsh was down are logged and skipped; a one-shot missed in downtime archives as `missed`. Cron means "execute at time X" — the plugin does not resurrect stale work.
- **Two execution modes.** `sub-agent` (default): the fire is worked by an isolated background worker that calls `cron_report` to backfill status and summary. `self`: handled in the bound conversation itself, best-effort reporting.
- **Followup or steer.** `followup` (default) queues a new turn when the session is idle and coalesces overdue occurrences into one annotated fire; `steer` lands mid-turn at the nearest step boundary — the watchdog option.
- **The plugin owns the clock.** The model only expresses intent (`every_seconds: 600`, `end_at: "..."`); all time math happens in the plugin and tool results echo absolute ISO times. The model never needs to know the current time.
- **Full traceability.** Every delivered fire produces a durable fire record (due time, policy, mode, status, summary), capped per task and configurable; ended tasks move to a capped history archive.
- **Skills and commands included.** A bundled `dsh-cron-config` skill mounts automatically and teaches the model when and how to use the tools; humans get `/cron` commands (`list` / `create` / `delete` / `fires` / `history`).

## Install

Requires a dsh host in the 0.3.0-rc line (peer dependencies: `@deepseek-ai/dsh-* >=0.3.0-rc.1 <0.4.0`) and Node `^24.22.3 || >=26.13.1`.

```bash
dsh plugin --profile tui add @aiwayds/dsh-cron
```

## Turn it on

| Where | What to do |
|---|---|
| Register | Add the package to the profile's `dsh.profile.bundles` (after `@deepseek-ai/dsh-base`) and restart the profile — the scheduler is always resident, no opt-in toggle |
| Ask the agent | "每 10 分钟检查一次 CI run 1234，最多查两小时，成功或失败就停" — the model routes through the bundled skill to `cron_create` |
| Type a command | `/cron create "*/10 * * * *" "检查 CI run 1234，终态则删除本任务" --for=7200` |

## More details

- **Configuration, tool reference, commands, persistence, limitations** — [English](docs/configuration.md) · [简体中文](docs/configuration.zh.md)
- **Design docs** — [CONTEXT.md](./CONTEXT.md) (glossary) and [docs/adr/](./docs/adr) (decision records)

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-cron/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

---

Licensed under the [Apache 2.0-NC License](./LICENSE) (identifier: LicenseRef-Apache-2.0-NC; NC = No Claude, not Non-Commercial). Source-available, not OSI-approved open source. The license text comes from [try-works/apachenc](https://github.com/try-works/apachenc) with its optional automated-agent notice removed. Copyright 2026 fan56.
