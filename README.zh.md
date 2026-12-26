<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-cron 图标">

  # dsh-cron

  **给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的有界定时任务：真实 cron 表达式与短间隔规则，只投递到绑定的那一个会话。**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-cron.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-cron)
  [![dsh plugin](https://img.shields.io/badge/dsh-plugin-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [English](README.md) | [简体中文](README.zh.md)
</div>

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-cron/stargazers">去 GitHub 点个 Star</a><br>关注作者的 <a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书</a></h3>
</div>

## 为什么需要 dsh-cron

`@deepseek-ai/dsh-schedule` 覆盖会话级提醒（`after` / `at` / `every_seconds`，下限 60 秒），协议本身也接受五段式 cron 规则。dsh-cron 的互补不在规则语法，而在**投递纪律**：触发只落在任务绑定的会话里；每个循环任务都带**强制有效期**，到期即止、不会无限跑；dsh 停机期间错过的触发**记录后跳过，绝不补跑**。

它同时是一个**独立、常驻的调度插件**：注册自己的 cordis 插件与时钟，不依赖官方 schedule bundle，装进哪个 profile 就在哪个 profile 开箱即用——宿主升级后不用去找隐藏的开关。两者可以共存：官方 schedule 管会话级提醒，dsh-cron 管长期有界的循环任务。

## 亮点

- **绑定单会话，绝不全局投递。** 每个任务带 `attach`：`creator`（默认）把每次触发投回创建任务的会话；`new` 为任务开一个专属会话。会话已停止的触发绝不改道——该次 occurrence 直接跳过。
- **没有无限 cron。** 每个循环任务都带强制有效期（`max_duration_seconds` 或 `end_at`），上限一年。到期后投递一次终态 `expired` 触发并自我归档；一次性任务触发一次后自动归档。
- **两种规则形态。** `cron`（标准 5 段表达式，宿主本地时区）或 `every_seconds`（间隔 ≥ 60 秒，锚定 `start_at`，首触发完整间隔后发生）。
- **只跳过，不迟到。** dsh 停机期间到期的 occurrence 记录后跳过；停机中错过的一次性任务归档为 `missed`。cron 的语义是"在时刻 X 执行"，插件不补跑过期任务。
- **两种执行模式。** `sub-agent`（默认）：触发由隔离的后台子代理处理，完成后调 `cron_report` 回填状态与摘要。`self`：在绑定的会话内处理，回填尽力而为。
- **followup 或 steer。** `followup`（默认）在会话空闲时排队新回合，忙时等待并把过期的多次触发合并成一次（带 `coalesced_count` 标注）；`steer` 在最近的步边界中途插入——看门狗选项。
- **插件管时钟。** 模型只表达意图（`every_seconds: 600`、`end_at: "..."`）；全部时间计算在插件内完成，工具结果回显绝对 ISO 时间。模型不需要知道现在几点。
- **全程可追溯。** 每次投递都留下持久化的触发记录（到期时间、策略、模式、状态、摘要），每任务条数有上限且可配置；结束的任务进入有上限的历史归档。
- **自带技能与命令。** 内置 `dsh-cron-config` 技能在启动时自动挂载，教模型何时、如何用这些工具；人类用 `/cron` 命令（`list` / `create` / `delete` / `fires` / `history`）。

## 安装

需要 0.3.0-rc 线的 dsh 宿主（peer 依赖：`@deepseek-ai/dsh-* >=0.3.0-rc.1 <0.4.0`）与 Node `^24.22.3 || >=26.13.1`。

```bash
dsh plugin --profile tui add @aiwayds/dsh-cron
```

## 开启

| 场景 | 做法 |
|---|---|
| 注册 | 把包加进 profile 的 `dsh.profile.bundles`（放在 `@deepseek-ai/dsh-base` 之后），重启 profile——调度器常驻，无需任何 opt-in 开关 |
| 对 agent 说 | "每 10 分钟检查一次 CI run 1234，最多查两小时，成功或失败就停"——模型经内置技能路由到 `cron_create` |
| 敲命令 | `/cron create "*/10 * * * *" "检查 CI run 1234，终态则删除本任务" --for=7200` |

## 更多细节

- **配置、工具参考、命令、持久化、边界** — [英文](docs/configuration.md) · [简体中文](docs/configuration.zh.md)
- **设计文档** — [CONTEXT.md](./CONTEXT.md)（术语表）与 [docs/adr/](./docs/adr)（决策记录）

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-cron/stargazers">去 GitHub 点个 Star</a><br>关注作者的 <a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书</a></h3>
</div>

---

本项目基于 [Apache 2.0-NC 许可证](./LICENSE) 发布（标识：LicenseRef-Apache-2.0-NC；NC 指 No Claude，不是 Non-Commercial）。该许可证为 source-available 许可，不是 OSI 认可的开源许可证。许可证文本取自 [try-works/apachenc](https://github.com/try-works/apachenc)，仅删去了其中可选的自动化代理提示段。Copyright 2026 fan56。
