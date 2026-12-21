### Found it useful? [Give it a Star on GitHub](https://github.com/fan56/dsh-cron/stargazers) · Follow the author on [Xiaohongshu](https://xhslink.cn/o/Qf1iWPJZiM)

![Example feature preview](preview.svg)

Bounded cron jobs for the [DeepSeek Harness (dsh)](https://github.com/deepseek-ai/deepseek-harness): real cron expressions and short intervals, delivered to exactly one bound session.

## Highlights

- **Bound to one session, never global.** `attach` picks the target: the creating session (default) or a dedicated new session. Stopped sessions cancel their tasks; fires are never rerouted.
- **No infinite cron.** Every recurring task carries a mandatory validity window, capped at one year. On expiry it delivers one terminal `expired` fire and archives itself; one-shots self-archive after a single fire.
- **Two rule shapes.** Standard 5-field cron expressions (host-local time) or `every_seconds` intervals of 60 seconds and up, first fire one full interval in.
- **Skipped, never late.** Occurrences that came due while dsh was down are logged and skipped; a missed one-shot archives as `missed`. No stale work is resurrected.
- **Traceable by default.** `sub-agent` mode works each fire in an isolated background worker and backfills status and summary via `cron_report`; every fire leaves a durable record. `followup` delivery waits for idle and coalesces overdue fires; `steer` lands mid-turn for watchdogs.
- **The plugin owns the clock.** The model only expresses intent; tool results echo absolute ISO times like `next_fire`.
- **Works out of the box.** A bundled `dsh-cron-config` skill mounts automatically so plain sentences like "check CI run 1234 every 10 minutes" create tasks; humans get `/cron list` / `create` / `delete` / `fires` / `history`.

## Install

Requires a dsh host in the 0.3.0-rc line (peer dependencies `@deepseek-ai/dsh-* >=0.3.0-rc.1 <0.4.0`).

```bash
dsh plugin --profile tui add @aiwayds/dsh-cron
```

Then add the package to the profile's `dsh.profile.bundles` (after `@deepseek-ai/dsh-base`) and restart the profile. The scheduler is always resident — no opt-in toggle.

## Turn it on

| Where | What to do |
|---|---|
| Ask the agent | "每 10 分钟检查一次 CI run 1234，最多查两小时，成功或失败就停" — the model routes through the bundled skill to `cron_create` |
| Type a command | `/cron create "*/10 * * * *" "检查 CI run 1234，终态则删除本任务" --for=7200` |
| Check status | `/cron list` for active tasks and next-fire times, `/cron fires <id>` for a task's fire records |
