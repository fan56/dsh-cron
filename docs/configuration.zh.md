# dsh-cron — 配置与参考

`@aiwayds/dsh-cron` 的技术参考：配置、工具面、命令面、持久化与边界。[README](../README.zh.md) 保持高层次；操作性内容都在这里。英文版：[configuration.md](./configuration.md)。

设计文档：[CONTEXT.md](../CONTEXT.md)（术语表）与 [docs/adr/](../docs/adr)（决策记录，ADR 0001–0010）。

## 环境要求

- 0.3.0-rc 线的 dsh 宿主——peer 依赖 `@deepseek-ai/dsh-* >=0.3.0-rc.1 <0.4.0`（钉在 `package.json`，版本范围不随 dist-tag 浮动）。
- Node `^24.22.3 || >=26.13.1`。

## 安装 / 卸载

```bash
dsh plugin --profile tui add @aiwayds/dsh-cron      # 安装
dsh plugin --profile tui remove @aiwayds/dsh-cron   # 卸载
```

安装后把包加进 profile 的 `dsh.profile.bundles`（放在 `@deepseek-ai/dsh-base` 之后），重启 profile。卸载时宿主自动收敛 profile：`dsh.profile.bundles` 条目被剪除、插件的 patch 层卸下——调度停止，内置 `dsh-cron-config` 技能随插件一起从注册表消失。

卸载后有意保留在磁盘上的数据（删数据是破坏性的，重装会重新加载）：

- `<dsh home>/storages/cron/<id>.json` — 活动任务及其触发记录，含有效期。
- `<dsh home>/storages/cron/_history.json` — 有上限的已结束任务归档。

连数据一起清除：`rm -r ~/.dsh/storages/cron`。重装语义见 [ADR 0002](../docs/adr/0002-skip-missed-occurrences.md)：插件离开期间到期的 occurrence 跳过并记录，绝不迟到投递；停机中错过的一次性任务归档为 `missed`。

旧版说明：0.2.0 之前的版本文档写过手动复制技能（`cp -r skill/cron $DSH_HOME/skills/`）。该做法已废弃——技能现在经 provider 注册表挂载。如果你复制过，删掉残留的 `$DSH_HOME/skills/cron` 目录，否则它会遮蔽打包的指南。

## 配置（profile patch 里的 `dsh-cron` 条目）

插件配置在 profile patch（`~/.dsh/profiles/<profile>/cordis.patch.yml`）的 `dsh-cron` 条目下。自 dsh 0.1.7 起，旧的 `settings.yaml` 在启动时一次性导入并改名 `settings.yaml.imported`。

| 键 | 默认值 | 含义 |
| --- | ------- | ------- |
| `fireHistoryLimit` | `7` | 每任务保留的触发记录数（淘汰最旧的）。 |
| `historyLimit` | `50` | `_history.json` 里保留的归档任务数。 |
| `tickIntervalMs` | `15000` | 调度器 tick 周期。 |
| `storageDir` | `""`（空） | 存储目录覆盖；空 = `<dsh home>/storages/cron`。 |

四个键都是 volatile（设置页可改，引擎每个 tick 现场读取）；`storageDir` 与 `tickIntervalMs` 在插件挂载时读取，改动重启后生效。

从 0.1.7 之前升级：旧 `settings.yaml` 里的顶层 `cron:` 段（宿主一次性导入后把文件改名 `settings.yaml.imported`——段名与本插件的条目 id 不匹配）在下一次插件启动时迁移一次。旧值与当前生效值不同的键自动写入 `dsh-cron` 条目；这次迁移记录在审计标记 `<dsh home>/storages/dsh-cron/legacy-import.json`。标记存在表示迁移不会重跑；写入失败则下次启动重试。

## 工具参考

注册在每个顶层运行时 agent 上；每个任务记录 `createdBy`。委派的子会话在创建时即被拒绝——其会话永远不会收到触发。

| 工具 | 用途 |
| ---- | ------- |
| `cron_create` | 创建任务。规则二选一（`cron` \| `every_seconds`）；循环任务必须恰好绑定一个窗口（`max_duration_seconds` \| `end_at`）。`attach` 选绑定会话：`creator`（默认）或 `new`（专属）。 |
| `cron_list` | 活动任务，含绑定会话、下次触发时间与保留的触发记录。 |
| `cron_delete` | 删除并归档（状态 `cancelled`）。未知 id 返回 `deleted: false`。 |
| `cron_report` | 回填某次触发的结果（`completed` / `failed` + 摘要）；一次性任务在 report 后归档。 |

### 规则约束（`cron_create`）

- `cron` 与 `every_seconds` 恰好给一个。`every_seconds` 必须是安全整数且 ≥ 60；间隔锚定 `start_at`，首触发在完整间隔后。
- 循环任务必须恰好给一个窗口：`max_duration_seconds`（正整数，≤ 一年——按 366 天算，宽松兼容闰日）或 `end_at`（RFC 3339 字符串或 epoch 毫秒，须在未来、一年以内）。没有无限 cron。
- 一次性任务（`recurring=false`）必须省略窗口，单次触发后自我归档。
- 可选 `start_at` 把首个锚点排在未来（必须晚于现在）。
- `attach`：`creator`（默认）或 `new`。`delivery_policy`：`followup`（默认）或 `steer`。`execution_mode`：`sub-agent`（默认）或 `self`。
- 任务 id 是 `cron_create` 返回的 8 位十六进制字符串。
- 按任务的 IANA `time_zone` 是计划中的快速跟进项（[ADR 0009](../docs/adr/0009-host-local-time-no-jitter.md)）。

### cron 语法

标准 5 段：`分钟 小时 日 月 星期`，支持列表（`1,3,5`）、区间（`1-5`）、步进（`*/2`）、月/星期名（`jan`、`mon`）。按**宿主本地时区**求值。

## Agent 用法（主要）

工具由 LLM 直接调用。人类说话就行：

- "每 10 分钟检查一次 CI run 1234，最多查两小时，成功或失败就停" →
  `cron_create({ every_seconds: 600, prompt: "检查 CI run 1234，终态则 cron_delete 本任务并汇报", max_duration_seconds: 7200 })`
- "工作日每天早上 9 点生成周报，到年底为止" →
  `cron_create({ cron: "0 9 * * 1-5", prompt: "生成本周周报", end_at: "2026-12-31T23:59:59+08:00" })`
- "每小时看一眼磁盘，如果超过 90% 立刻插进来提醒我" →
  `cron_create({ cron: "0 * * * *", prompt: "检查磁盘使用率", delivery_policy: "steer", execution_mode: "self", max_duration_seconds: 86400 })`

每次触发以 `[CRON FIRE]` 框架送达（防注入的 framing），含任务 id、prompt；合并投递时带 `coalesced_count`。

## 人类用法（`/cron`）

```
/cron list
/cron create "*/10 * * * *" "检查 CI run 1234，终态则删除本任务" --for=7200
/cron create "0 9 * * 1-5" "生成周报" --until=2026-12-31T23:59:59+08:00
/cron create "0 * * * *" "磁盘水位巡检" --new-session --for=2592000
/cron delete a1b2c3d4
/cron fires a1b2c3d4
/cron history 20
```

`/cron create "<cron|every=N>" "<prompt>"` 的旗标：`--once`、`--steer`、`--self`、`--new-session`、`--for=<seconds>`、`--until=<iso>`、`--start=<iso>`。`--new-session` 为任务开专属会话，而不是绑定你敲命令的会话。`/cron history [N]` 默认 10 条（上限 `historyLimit`）。

## 技能（模型指引）——默认安装

npm 包里带 `dsh-cron-config` 技能（`skill/dsh-cron-config/SKILL.md`），教模型何时、如何用这些工具（规则选择、窗口思维、会话绑定、部署盯梢与看门狗模式）。它自动挂载：插件启动时向宿主技能注册表注册（`ctx.skills` provider，bundled rank），装插件即装技能——不用复制文件到 `$DSH_HOME/skills`，卸插件技能随之消失，无残留。在任何顶层会话里说"每 10 分钟检查一次 CI"或"盯这次部署直到结束"，模型就会经技能路由到 `cron_create`。

## 持久化与生命周期

存储在 profile 层，重启后绑定仍在；每个任务文件记录它投递到的唯一会话（[ADR 0001](../docs/adr/0001-profile-anchored-in-process-scheduler.md)、[ADR 0010](../docs/adr/0010-session-anchored-delivery.md)）：

```
$DSH_HOME/storages/cron/<8位十六进制id>.json   # 活动任务及其触发记录
$DSH_HOME/storages/cron/_history.json          # 有上限的已结束任务归档
```

写入是原子的（tmp + fsync + rename）；损坏的文件跳过，从不致命。

生命周期跟随会话（ADR 0010）：冷会话（宿主重启）在触发到期时按需恢复；已停止的会话（`stopActivity` 归档）取消其任务；归档仍持有 cron 任务的会话会被拒绝，直到任务停止。

## 边界

- **触发需要活着的 profile**：dsh-cron 按设计是进程内插件（[ADR 0001](../docs/adr/0001-profile-anchored-in-process-scheduler.md)；MCP server 无法推送）。dsh 没运行时什么都不触发，停机期间积累的 occurrence 按策略跳过。冷会话在触发到期时按需恢复，但仅在宿主进程存活期间。
- **投递只跟随绑定的会话**（ADR 0010）：会话已停止的任务持续跳过，直到会话回来或以 stop-with-activity 停止（后者取消任务）。设计上不改道到别的会话。
- **子代理会话既不能创建也不能接收**：委派的子会话在 `cron_create` 即被拒绝，也永远不会成为投递目标。
- **日历时间取宿主时区**：日历规则读宿主时钟的时区；UTC 容器里的挂钟 schedule 会偏移（[ADR 0009](../docs/adr/0009-host-local-time-no-jitter.md)）。
- **`self` 模式的结果回填尽力而为**：没有任何机制能强迫模型调 `cron_report`；可追溯的默认是 sub-agent 模式。
- **每个 tick 只提交一次 steer**：当一条 steer 还在 inbox 里未被消费时，后续 occurrence 仍按 tick 逐次提交而不是合并（dsh 的 inbox 无法被插件内省）。

## 架构

```
src/
  index.ts        插件入口：配置、agent/created 挂载、/cron、tick 循环、会话生命周期
  scheduler.ts    不依赖 dsh 的 tick 引擎（触发、合并、跳过、到期）
  attach.ts       会话绑定粘合：目标解析、冷恢复、专属会话
  rule.ts         选择器 + 有效期校验、occurrence 计算
  cron-expr.ts    5 段 cron 解析 + 下次触发计算
  framing.ts      [CRON FIRE] 模型框架（防注入）
  tools.ts        cron_create / cron_list / cron_delete / cron_report
  store.ts        按 id 的 JSON 任务存储 + 有上限历史（原子写入）
  legacy-import.ts `cron:` 段一次性迁移（0.1.5 → 0.1.7）+ 审计标记
  types.ts        数据模型与时钟接缝
  paths.ts        dsh home 解析
test/             编译产物的单元测试（假时钟/假 agent）
scripts/
  smoke-boot.mjs  真宿主冒烟：打包 → 临时 profile → 启动
e2e/              podman 套件：tmux 驱动真 dsh TUI 对抗脚本化的 mock LLM
```

## E2E

`e2e/run-e2e.sh` 构建容器镜像（Ubuntu + Node + 全局 dsh + 打包的插件 tarball），在 tmux 里驱动真 TUI 对抗容器内 mock OpenAI 兼容 LLM——无凭证、完全确定，与 CI 门禁同一套。场景：profile 组装、TUI 启动、self 模式链路（创建 → 触发 → `[CRON FIRE]` 框架落进活回合 → `cron_report` → store 断言 `completed`）、sub-agent 链路、命令与到期（`/cron list` / `/cron help`、窗口关闭 → 归档 `expired`、`/cron delete` → 归档 `cancelled`）。

```bash
./e2e/run-e2e.sh                   # 开发机（走 registry 镜像）
CLEAN_NETWORK=1 ./e2e/run-e2e.sh   # CI 同款网络（官方端点）
```

移植自 [@aiwayds/pi-kimi-cron](https://github.com/fan56/pi-kimi-cron)（其本身移植自 Kimi Code 的 cron 模块），按 dsh 运行时重新设计——差异记录在 [docs/adr/](../docs/adr)。

## 许可

本项目基于 [Apache 2.0-NC 许可证](../LICENSE) 发布（标识：LicenseRef-Apache-2.0-NC；NC 指 No Claude，不是 Non-Commercial）。该许可证为 source-available 许可，不是 OSI 认可的开源许可证。许可证文本取自 [try-works/apachenc](https://github.com/try-works/apachenc)，仅删去了其中可选的自动化代理提示段。Copyright 2026 fan56。
