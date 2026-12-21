### 觉得有用？[去 GitHub 点个 Star](https://github.com/fan56/dsh-cron/stargazers) · 关注作者的[小红书](https://xhslink.cn/o/Qf1iWPJZiM)

![功能预览](preview.zh.svg)

给 [DeepSeek Harness（dsh）](https://github.com/deepseek-ai/deepseek-harness)的有界定时任务：真实 cron 表达式与短间隔规则，只投递到绑定的那一个会话。

## 亮点

- **绑定单会话，绝不全局投递。** `attach` 选目标：创建任务的会话（默认）或专属新会话。会话停止任务即取消；触发绝不改道。
- **没有无限 cron。** 每个循环任务都带强制有效期，上限一年。到期后投递一次终态 `expired` 触发并自我归档；一次性任务单次触发后自动归档。
- **两种规则形态。** 标准 5 段 cron 表达式（宿主本地时区）或 60 秒起的 `every_seconds` 间隔，首触发在完整间隔后。
- **只跳过，不迟到。** dsh 停机期间到期的 occurrence 记录后跳过；错过的一次性任务归档为 `missed`。不补跑过期任务。
- **默认可追溯。** `sub-agent` 模式把每次触发交给隔离的后台子代理，经 `cron_report` 回填状态与摘要；每次触发都留下持久记录。`followup` 投递等空闲并合并过期触发；`steer` 中途插入，适合看门狗。
- **插件管时钟。** 模型只表达意图；工具结果回显 `next_fire` 这样的绝对 ISO 时间。
- **开箱即用。** 内置 `dsh-cron-config` 技能自动挂载，一句"每 10 分钟检查一次 CI run 1234"就能建任务；人类用 `/cron list` / `create` / `delete` / `fires` / `history`。

## 安装

需要 0.3.0-rc 线的 dsh 宿主（peer 依赖 `@deepseek-ai/dsh-* >=0.3.0-rc.1 <0.4.0`）。

```bash
dsh plugin --profile tui add @aiwayds/dsh-cron
```

然后把包加进 profile 的 `dsh.profile.bundles`（放在 `@deepseek-ai/dsh-base` 之后），重启 profile。调度器常驻——无需任何 opt-in 开关。

## 开启

| 场景 | 做法 |
|---|---|
| 对 agent 说 | "每 10 分钟检查一次 CI run 1234，最多查两小时，成功或失败就停"——模型经内置技能路由到 `cron_create` |
| 敲命令 | `/cron create "*/10 * * * *" "检查 CI run 1234，终态则删除本任务" --for=7200` |
| 查状态 | `/cron list` 看活动任务与下次触发时间，`/cron fires <id>` 看某任务的触发记录 |
