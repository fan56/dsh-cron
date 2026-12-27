/**
 * dsh-cron — cron scheduling for the DeepSeek Harness as an independent
 * plugin: bounded tasks with calendar (cron) and interval (every_seconds)
 * rules, each bound to exactly one session (ADR 0010 — creator by default or
 * a dedicated new session; never global), delivered via followup or steer.
 *
 * Shape follows the ecosystem conventions: a schemastery Config schema
 * (entry `dsh-cron` in the profile patch), tools registered on every runtime
 * agent through the agent's own tool context (ADR 0006 — no root filter;
 * sub-agents already carry full tool access, and boundedness is what contains
 * risk), the /cron command registered from the plugin itself through the
 * shared dsh-commands registry (optional peer, mounted via ctx.inject), zero
 * npm dependencies in the shipped artifact.
 *
 * @module dsh-cron
 */

import { resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

// Types only (erased at emit); dsh-commands is an optional peer, so hosts
// without it still load this plugin — see the guarded registration below.
import type { CommandDefinition, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
// Type-only side-effect import: loads dsh-settings' `declare module
// '@deepseek-ai/cordis'` augmentation, which is what puts `ctx.settings`
// (a SettingsForms service since 0.1.7) on the Context type. There is no
// runtime import — the host provides the settings service.
import type {} from '@deepseek-ai/dsh-settings'
// Types only: loads dsh-workspace's cordis Events augmentation
// (`workspace/session-activity` / `workspace/session-stop`) and the
// merge-extensible SessionActivityKindMap this plugin adds `cron` to.
// No runtime import — the host provides the workspace service.
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-workspace/types'
import type { Context } from '@deepseek-ai/cordis'
// Types only (erased at emit): dsh-skill's published lib imports host-closure
// siblings (dsh-scope, dsh-llm) that a plugin repo's own graph does not carry,
// so the runtime service comes from the host and these types only shape the
// provider object handed to ctx.skills.registerProvider.
import type { SkillCandidate, SkillDefinition, SkillProvider } from '@deepseek-ai/dsh-skill'
import z from '@deepseek-ai/schemastery'

import { CronEngine, type AgentLike, type DeliveryOutcome } from './scheduler.ts'
import { nextOccurrence } from './rule.ts'
import { createHistoryStore, createTaskStore } from './store.ts'
import { registerCronTools, type ToolRegistrarContext } from './tools.ts'
import {
  cancelTasksOfSession,
  createDedicatedSessionFactory,
  createTargetResolver,
  pruneOrphanTasks,
  type BindableAgent,
  type ResolvedSessionAgent,
} from './attach.ts'
import { defaultCronDir, resolveDshHome } from './paths.ts'
import { runLegacySettingsImport, type LegacyImportLogger, type SettingsUpdateSeam } from './legacy-import.ts'
import { cronFireMessage } from './fire-message.ts'
import { mountUiSurface } from './ui-surface.ts'
import { systemClock, type CronConfig, type CronTask } from './types.ts'

// ---------------------------------------------------------------------------
// Producer message source (0.1.7 merge-extensible `MessageSourceMap`)
// ---------------------------------------------------------------------------

/**
 * Durable attribution for cron fire deliveries. Consumers that switch on
 * `kind`—for example dsh-approval-policy's unattended approval gate—can
 * classify cron-driven turns instead of confusing them with a human user.
 * dsh 0.1.7 removed the shared `plugin` kind: every producer declares its own
 * kind through the merge-extensible `MessageSourceMap`; consumers fall through
 * unknown kinds by contract.
 */
export interface CronFireMessageSource {
  readonly kind: 'cron'
}

import type {} from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    cron: CronFireMessageSource
  }
}

// Types only: the archive-admission waterfall keys off merge-extensible
// activity kinds; `cron` marks sessions that still hold active cron tasks.
declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap {
    cron: true
  }
}

export const name = 'dsh-cron'

/** Services required before the engine can mount. */
export const inject = ['settings', 'agents', 'tools', 'skills']

// ---------------------------------------------------------------------------
// Bundled skill (default install)
// ---------------------------------------------------------------------------

/**
 * The usage/config guide ships inside the package and mounts through the
 * host's `ctx.skills` provider registry at boot — installing the plugin is
 * the skill install; no file copy into `$DSH_HOME/skills` and no uninstall
 * residue. Type-only dsh-skill import: see the note at the top of this file.
 */

/** Mirrors dsh-skill's bundled-skill rank (hardcoded there too; ordering hint only). */
const BUNDLED_SKILL_RANK = 600

/** Provider name under `ctx.skills`; doubles as the skill name. */
const SKILL_PROVIDER_NAME = 'dsh-cron-config'

/** Packaged skill body; `../skill/` resolves to the package root from lib/. */
const SKILL_BODY_URL = new URL('../skill/dsh-cron-config/SKILL.md', import.meta.url)

/** Resource base served with the skill so its relative links resolve. */
const SKILL_RESOURCE_BASE = {
  kind: 'directory',
  path: fileURLToPath(new URL('../skill/dsh-cron-config/', import.meta.url)),
} as const

const SKILL_INVOCATION = { modelInvocable: true, userInvocable: true } as const

/** Routing description; must stay identical to the SKILL.md frontmatter (asserted in tests). */
const SKILL_DESCRIPTION =
  'Schedule bounded recurring or one-shot tasks with cron_create — interval polling (每 10 分钟检查一次), calendar rules (每天 9 点/每周一/工作日), deployment monitors that stop on success/failure, and mid-turn watchdogs (卡死检测/上下文守卫). Use when the user says 定时任务、cron、每 N 分钟、每天几点、到点自动跑、监控直到成功、watchdog, or wants work to happen later. Not for within-this-session reminders of a few minutes (that is dsh-schedule\'s after/at). Every task is bound to one session — this one by default, or a dedicated new one; never delivered globally.'

const SKILL_CANDIDATE: SkillCandidate = {
  name: SKILL_PROVIDER_NAME,
  description: SKILL_DESCRIPTION,
  invocation: SKILL_INVOCATION,
  provider: SKILL_PROVIDER_NAME,
  source: 'bundled',
  resourceBase: SKILL_RESOURCE_BASE,
  rank: BUNDLED_SKILL_RANK,
  locator: SKILL_BODY_URL,
}

const skillProvider: SkillProvider = {
  name: SKILL_PROVIDER_NAME,
  list: () => Promise.resolve([SKILL_CANDIDATE]),
  async get(_candidate): Promise<SkillDefinition> {
    return {
      name: SKILL_CANDIDATE.name,
      description: SKILL_CANDIDATE.description,
      invocation: SKILL_CANDIDATE.invocation,
      provider: SKILL_CANDIDATE.provider,
      source: SKILL_CANDIDATE.source,
      resourceBase: SKILL_RESOURCE_BASE,
      content: stripFrontmatter(await readFile(SKILL_BODY_URL, 'utf8')),
    }
  },
}

/**
 * Strip a leading YAML frontmatter block (`---` / body / `---`) from a skill
 * markdown file. `SkillDefinition.content` must be the instruction body after
 * metadata removal — the same shape the filesystem provider serves — so the
 * bundled SKILL.md, which keeps its frontmatter for the GitHub/manual install
 * paths, has the block removed when served through {@link skillProvider.get}.
 * Tolerant by design: input that does not open with a `---` line, or whose
 * frontmatter block is never closed, is returned unchanged.
 */
export function stripFrontmatter(raw: string): string {
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0 || raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return raw
  let lineStart = firstLineEnd + 1
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      return raw.slice(nextNewline < 0 ? raw.length : nextNewline + 1).trim()
    }
    if (nextNewline < 0) return raw
    lineStart = nextNewline + 1
  }
  return raw
}

// dsh 0.1.7 settings: the runtime namespace registry is gone. A plugin's
// settings page is the projection of its `Config` schema (below) and the
// namespace is the profile entry id — `dsh-cron` here (cordis.patch.yml).
// The host renames a legacy settings.yaml to settings.yaml.imported after its
// one-shot import keyed by "section name = entry id" — the old top-level
// `cron:` section does NOT match and is silently dropped by the host;
// legacy-import.ts recovers it once at boot (see the end of apply()).

/** The `dsh-cron` config entry: user-editable from the settings page
 *  (volatile is the 0.1.7 contract for settings-page fields). */
export const Config = z.object({
  /** Per-task fire-record retention; oldest evicted. Default 7. */
  fireHistoryLimit: z.number().default(7).volatile(),
  /** Archived-task FIFO cap for _history.json. Default 50. */
  historyLimit: z.number().default(50).volatile(),
  /** Tick loop period in ms. Default 15000. */
  tickIntervalMs: z.number().default(15000).volatile(),
  /** Storage directory override; empty = <dsh home>/storages/cron. */
  storageDir: z.string().default('').volatile(),
})

/** Volatile Config fields arrive as live references; `.get()` snapshots the
 *  current value (the host swaps references in-place on volatile updates). */
interface VolatileRef<T> {
  get(): T
}

export interface CronRuntimeConfig {
  fireHistoryLimit: VolatileRef<number>
  historyLimit: VolatileRef<number>
  tickIntervalMs: VolatileRef<number>
  storageDir: VolatileRef<string>
}

/** Structural slice of the live dsh agent runtime used for delivery. */
interface RuntimeAgent {
  followup(message: unknown): void
  steer(message: unknown): void
  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>
}

/** Optional host services. cordis forbids reading a service without
 *  declaring it, so each one arrives through a ctx.inject hook that fills a
 *  late-bound slot; until it mounts, the affected capability stands down
 *  (cold sessions just skip per ADR 0002). */
interface HostServices {
  agents: {
    get(id: string): BindableAgent | undefined
    create(options: { sessionId: string; meta?: { cwd?: string } }): Promise<{ agent: BindableAgent }>
    roots(): BindableAgent[]
  }
  sessionController?: {
    resolveAgent(sessionId: string): Promise<ResolvedSessionAgent>
  }
  sessionQuery?: {
    listSessions(): Promise<Array<{ header: { id: string } }>>
  }
  workspace?: Record<string, unknown>
}

export async function apply(ctx: Context, config: CronRuntimeConfig): Promise<void> {
  // The bundled usage/config guide rides the host's skill registry (default
  // install): `inject = ['skills']` guarantees the service exists on every
  // real host; register unconditionally so a missing service fails loud
  // instead of silently dropping the skill.
  ctx.skills.registerProvider(() => skillProvider)

  const cfgNow = (): CronConfig => ({
    fireHistoryLimit: config.fireHistoryLimit.get(),
    historyLimit: config.historyLimit.get(),
    tickIntervalMs: config.tickIntervalMs.get(),
    storageDir: config.storageDir.get(),
  })

  const dir = resolveStorageDir(cfgNow().storageDir)
  const store = createTaskStore(dir)
  const historyStore = createHistoryStore(dir, cfgNow().historyLimit)

  const host = (): HostServices => ctx as unknown as HostServices
  let sessionController: HostServices['sessionController'] | undefined
  let sessionQuery: HostServices['sessionQuery'] | undefined

  /**
   * Production delivery seam (ADR 0003/0005): steer submits unconditionally
   * (dsh consumes it at the nearest step boundary); followup claims the true
   * idle phase via runMaintenance — a synchronous rejection means the target
   * is mid-turn and the engine keeps the fire due for coalescing.
   */
  const deliver = async (target: AgentLike, text: string, policy: 'followup' | 'steer'): Promise<DeliveryOutcome> => {
    const runtime = target as unknown as RuntimeAgent
    // 自有 kind 'cron'：为定时触发投递保留 durable attribution（见 fire-message.ts）。
    const message = cronFireMessage(text)
    if (policy === 'steer') {
      runtime.steer(message)
      return 'delivered'
    }
    try {
      await runtime.runMaintenance(async () => {
        runtime.followup(message)
      })
      return 'delivered'
    } catch {
      return 'busy'
    }
  }

  let refreshUi = (): void => {}
  const engine = new CronEngine({
    clock: systemClock,
    store,
    historyStore,
    config: {
      get fireHistoryLimit() {
        return cfgNow().fireHistoryLimit
      },
    },
    logger: ctx.logger,
    resolveTarget: createTargetResolver({
      getAgent: (id) => host().agents.get(id),
      resolveSessionAgent: async (id) => {
        const sc = sessionController
        return sc === undefined ? undefined : sc.resolveAgent(id)
      },
    }),
    createDedicated: createDedicatedSessionFactory({
      createAgent: (options) => host().agents.create(options),
      cwdOf: (createdBy) => host().agents.get(createdBy)?.session?.header?.cwd,
    }),
    deliver,
    onChange: () => refreshUi(),
  })

  const uiSurface = mountUiSurface({
    ctx,
    listTasks: () => engine.listTasks(),
    now: () => systemClock.now(),
  })
  refreshUi = () => uiSurface.refresh()
  ctx.effect(() => () => uiSurface.dispose(), 'dsh-cron: ui-surface')

  // Optional service hooks: each fires when (or if) the host mounts the
  // service; the plugin must work without any of them.
  ctx.inject(['sessionController'], (scCtx) => {
    sessionController = (scCtx as unknown as HostServices).sessionController
  })
  ctx.inject(['sessionQuery'], (sqCtx) => {
    sessionQuery = (sqCtx as unknown as HostServices).sessionQuery
  })

  // Tools on every runtime agent (ADR 0006): the plugin does not apply
  // dsh-schedule's root filter, and the agent-local effect unwinds each
  // registration when the agent is disposed. The listener returns undefined
  // to satisfy 0.1.7's serial agent/created contract.
  ctx.effect(() => {
    return ctx.on('agent/created', ({ agent }) => {
      agent.ctx.effect(() => registerCronTools(agent.ctx as unknown as ToolRegistrarContext, agent, engine))
      return undefined
    })
  }, 'dsh-cron: agent tools')

  // Boot: rehydrate from disk (skipping downtime-accrued occurrences per
  // ADR 0002, archiving pre-0010 unbound tasks per ADR 0010), prune tasks
  // whose bound session no longer exists, and start the tick loop on a plain
  // unref'd interval, cleared when the plugin is disposed.
  ctx.effect(() => {
    mkdirSync(dir, { recursive: true })
    void engine
      .rehydrate()
      .then(async ({ skipped, missed, unbound }) => {
        const parts = [`${skipped} occurrence(s) skipped`, `${missed} one-shot(s) missed`]
        if (unbound > 0) parts.push(`${unbound} unbound task(s) cancelled`)
        ctx.logger.info(`cron: rehydrated store at ${dir} — ${parts.join(', ')}`)
        const pruned = await pruneOrphanTasks(engine, sessionExists)
        if (pruned > 0) ctx.logger.info(`cron: archived ${pruned} task(s) whose session no longer exists (ADR 0010)`)
        uiSurface.refresh()
      })
      .catch((error: unknown) => {
        ctx.logger.warn(`cron: rehydrate failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    const timer = setInterval(() => {
      void engine.tick()
    }, Math.max(cfgNow().tickIntervalMs, 1000))
    timer.unref()
    return () => {
      clearInterval(timer)
    }
  }, 'dsh-cron: tick loop')

  // Session lifecycle (ADR 0010, optional workspace service): an archive
  // request for a session that still holds cron tasks is refused via the
  // activity waterfall; a stop (archive with stopActivity) cancels them.
  ctx.inject(['workspace'], (wctx) => {
    const workspace = (wctx as unknown as HostServices).workspace
    if (workspace === undefined) return
    wctx.effect(() => {
      const activity = ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
        const active = engine.listTasks().filter((t) => t.sessionId === sessionId)
        const rest = await next()
        if (active.length === 0) return rest
        return [
          {
            kind: 'cron' as const,
            items: active.map((t) => ({ id: t.id, label: t.prompt.slice(0, 60) })),
          },
          ...rest,
        ]
      })
      const stop = ctx.on('workspace/session-stop', async ({ sessionIds }) => {
        for (const sessionId of sessionIds) {
          const cancelled = await cancelTasksOfSession(engine, sessionId)
          if (cancelled.length > 0) {
            ctx.logger.info(`cron: session ${sessionId} stopped; ${cancelled.length} attached task(s) cancelled (ADR 0010)`)
          }
        }
      })
      return () => {
        stop()
        activity()
      }
    }, 'dsh-cron: session lifecycle')
  })

  // Session-existence probe for the boot sweep. Without sessionQuery the
  // answer is "assume alive" — the sweep stands down rather than prune blind.
  function sessionExists(sessionId: string): Promise<boolean> {
    const query = sessionQuery
    if (!query) return Promise.resolve(true)
    return query
      .listSessions()
      .then((rows) => rows.some((row) => row.header.id === sessionId))
      .catch(() => true)
  }

  // /cron command through the shared registry (optional peer; guarded like
  // dsh-vault so hosts without dsh-commands still load the plugin).
  ctx.inject(['commands'], (cmdCtx) => {
    const commands = (cmdCtx as {
      commands?: { register(definition: CommandDefinition): () => void }
    }).commands
    if (commands?.register === undefined) return
    cmdCtx.effect(() => {
      const definition: CommandDefinition = {
        name: 'cron',
        description: '定时任务：list | create | delete | fires | history | ui | help（绑定会话、有界、可追溯）',
        input: {
          hint: '[list | create "<cron|every=N>" "<prompt>" [--once] [--steer] [--self] [--new-session] (--for=<seconds>|--until=<iso>) [--start=<iso>] | delete <id> | fires <id> | history [N] | ui | help]',
        },
        handler: (invocation) => handle(invocation),
      }
      return commands.register(definition)
    }, 'dsh-cron: /cron')
  })

  const handle = async (invocation: CommandInvocation): Promise<CommandResult> => {
    const raw = invocation.rawInput.trim()
    const [action = '', ...rest] = raw.split(/\s+/)
    try {
      switch (action) {
        case '':
          return ok(HELP)
        case 'list':
        case 'ls':
          return await doList()
        case 'create':
        case 'add':
          return await doCreate(rest, invocation)
        case 'delete':
        case 'rm':
          return await doDelete(rest[0] ?? '')
        case 'fires':
          return await doFires(rest[0] ?? '')
        case 'history':
          return await doHistory(rest[0] ?? '10')
        case 'ui':
          return await doUi()
        case 'help':
        case '?':
          return ok(HELP)
        default:
          return fail(`未知子动作 “${action}”。\n\n${HELP}`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return fail(`cron ${action} 失败：${message}`)
    }
  }

  function describe(task: CronTask): string {
    const next = nextOccurrence(task, task.cursorAt)
    return [
      `${task.id}  ${task.recurring ? '↻ recurring' : '→ one-shot'}  ${ruleHuman(task)}  mode=${task.executionMode}  policy=${task.deliveryPolicy}  attach=${task.attach}`,
      `  prompt: ${task.prompt}`,
      `  session: ${task.sessionId}${task.attach === 'creator' ? ' (creator)' : ' (dedicated)'}`,
      `  created_by: ${task.createdBy}  |  window_end: ${task.windowEnd === null ? '—' : new Date(task.windowEnd).toISOString()}`,
      `  last: ${task.lastFiredAt === 0 ? 'never' : new Date(task.lastFiredAt).toISOString()}  |  next: ${next === null ? '—' : new Date(next).toISOString()}  |  fires: ${task.fires.length}`,
    ].join('\n')
  }

  async function doList(): Promise<CommandResult> {
    const tasks = engine.listTasks()
    if (tasks.length === 0) return ok('当前没有定时任务。')
    return ok(`${tasks.length} 个任务：\n\n${tasks.map((t) => describe(t)).join('\n\n')}`)
  }

  async function doUi(): Promise<CommandResult> {
    if (!uiSurface.active) return doList()
    uiSurface.openPanel()
    return ok('已打开 Cron Jobs 面板。')
  }

  async function doCreate(args: string[], invocation: CommandInvocation): Promise<CommandResult> {
    // create "<cron|every=N>" "<prompt...>" [--once] [--steer] [--self] [--new-session] (--for=S|--until=iso) [--start=iso]
    const positional: string[] = []
    const flags = new Map<string, string | true>()
    for (const token of args) {
      if (token.startsWith('--')) {
        const body = token.slice(2)
        const eq = body.indexOf('=')
        if (eq === -1) flags.set(body, true)
        else flags.set(body.slice(0, eq), body.slice(eq + 1))
      } else {
        positional.push(token)
      }
    }
    const rule = positional[0]
    const prompt = positional.slice(1).join(' ')
    if (rule === undefined || prompt.length === 0) {
      return fail(USAGE_CREATE)
    }
    const input: Record<string, unknown> = { prompt }
    if (rule.startsWith('every=')) input.every_seconds = Number(rule.slice('every='.length))
    else input.cron = rule
    if (flags.has('once')) input.recurring = false
    if (flags.has('steer')) input.delivery_policy = 'steer'
    if (flags.has('self')) input.execution_mode = 'self'
    if (flags.has('new-session') || flags.has('new')) input.attach = 'new'
    const forSeconds = flags.get('for')
    if (typeof forSeconds === 'string') input.max_duration_seconds = Number(forSeconds)
    const until = flags.get('until')
    if (typeof until === 'string') input.end_at = until
    const start = flags.get('start')
    if (typeof start === 'string') input.start_at = start
    try {
      const task = await engine.createTask(input, invocation.agent.id)
      const next = nextOccurrence(task, task.cursorAt)
      return ok(
        `已创建 ${task.id}：${ruleHuman(task)}${task.recurring ? '（循环）' : '（一次性）'}  attach=${task.attach}\n` +
          `  prompt: ${task.prompt}\n` +
          `  session: ${task.sessionId}\n` +
          `  窗口截止: ${task.windowEnd === null ? '—' : new Date(task.windowEnd).toISOString()}\n` +
          `  下次触发: ${next === null ? '—' : new Date(next).toISOString()}`,
      )
    } catch (error) {
      return fail(`创建被拒绝：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async function doDelete(id: string): Promise<CommandResult> {
    if (!id) return fail('用法：/cron delete <id>')
    const removed = await engine.deleteTask(id)
    if (!removed) return fail(`没有 id 为 ${id} 的任务。`)
    return ok(`已删除 ${id}（历史归档为 cancelled）。`)
  }

  async function doFires(id: string): Promise<CommandResult> {
    if (!id) return fail('用法：/cron fires <taskId>')
    const active = engine.getTask(id)
    const fires = active?.fires ?? (await historyStore.get(id))?.fires ?? []
    if (fires.length === 0) return fail(`任务 ${id} 没有触发记录（不在活动列表也不在历史）。`)
    const body = fires
      .map(
        (f) =>
          `fire ${f.fireId}  status=${f.status}  coalesced=${f.coalescedCount}\n` +
          `    due: ${new Date(f.dueAt).toISOString()}  |  delivered: ${new Date(f.deliveredAt).toISOString()}` +
          (f.summary ? `\n    summary: ${f.summary.split('\n')[0]?.slice(0, 160)}` : '') +
          (f.error ? `\n    error: ${f.error}` : ''),
      )
      .join('\n\n')
    return ok(`任务 ${id} 的触发记录（每任务最多保留 ${cfgNow().fireHistoryLimit} 条）：\n\n${body}`)
  }

  async function doHistory(limitRaw: string): Promise<CommandResult> {
    const parsed = Number.parseInt(limitRaw, 10)
    const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, cfgNow().historyLimit) : 10
    const entries = await historyStore.list(limit)
    if (entries.length === 0) return ok('还没有归档任务。')
    const body = entries
      .map((e) => {
        const last = e.fires[e.fires.length - 1]
        return [
          `${e.id}  ${e.recurring ? '↻' : '→'}  status=${e.status}`,
          `    ended: ${new Date(e.endedAt).toISOString()}  |  fires: ${e.fires.length}${last?.summary ? `  |  last: ${last.summary.split('\n')[0]?.slice(0, 120)}` : ''}`,
        ].join('\n')
      })
      .join('\n\n')
    return ok(`最近 ${entries.length} 条归档（上限 ${cfgNow().historyLimit}）：\n\n${body}`)
  }

  // ---- One-time legacy settings import (0.1.5 → 0.1.7 upgrade path) ----
  // The 0.1.7 host imports the old settings.yaml ONCE by "section name =
  // entry id" and renames it settings.yaml.imported — this plugin's legacy
  // section was named `cron`, so the host's import silently dropped it.
  // Recover it here (see legacy-import.ts). Wired through
  // ctx.inject(['settings'], …) instead of a direct `ctx.settings` read: a
  // real boot can run apply() before the settings service mounts, and the
  // direct read then silently no-settings'd the import away every boot. The
  // inject callback fires the moment the service exists (immediately when it
  // already does — fake-ctx tests stay synchronous), fire-and-forget so
  // activation never waits on it. Fully contained: any failure only warns
  // and leaves the audit marker unwritten, so the next boot retries;
  // activation never depends on this.
  ctx.inject(['settings'], (sctx) => {
    void runLegacySettingsImport({
      home: resolveDshHome(),
      settings: (sctx as unknown as { settings?: SettingsUpdateSeam }).settings,
      logger: (ctx as unknown as { logger?: LegacyImportLogger }).logger,
      getCurrent: (key) => cfgNow()[key],
    }).catch((error) => {
      ctx.logger.warn(`dsh-cron 旧 settings 迁移失败（不影响启动，下次启动重试）：${error instanceof Error ? error.message : String(error)}`)
    })
  })
}

function ruleHuman(task: CronTask): string {
  return task.selector.kind === 'cron' ? task.selector.cron : `every ${task.selector.everySeconds}s`
}

function resolveStorageDir(configured: string): string {
  return configured.trim() === '' ? defaultCronDir() : resolve(configured)
}

const USAGE_CREATE =
  '用法：/cron create "<cron|every=N>" "<prompt>" [--once] [--steer] [--self] [--new-session] (--for=<seconds>|--until=<iso>) [--start=<iso>]\n' +
  '例：/cron create "*/10 * * * *" "检查 CI run 1234，终态则删除本任务" --for=7200\n' +
  '    /cron create "0 9 * * *" "晨报" --new-session --for=2592000'

const HELP = [
  '定时任务（有界、可追溯、绑定会话）：',
  '  /cron list                                — 全部活动任务',
  `  ${USAGE_CREATE.split('\n')[0]}`,
  '        循环任务必须给窗口：--for=<秒> 或 --until=<RFC3339>，最长 1 年',
  '        任务固定投递到其绑定的会话：默认创建会话；--new-session 开专属新会话',
  '  /cron delete <id>                         — 删除并归档',
  '  /cron fires <id>                          — 某任务的触发记录（每任务留最近 N 条）',
  '  /cron history [N=10]                      — 归档历史',
  '  /cron ui                                  — 打开 Cron Jobs 面板（无 UI 时回退 list）',
  '  /cron help                                — 本帮助',
  '',
  '更推荐直接用自然语言让模型调 cron_create / cron_list / cron_delete / cron_report。',
].join('\n')

function ok(text: string): CommandResult {
  return { kind: 'success', text }
}

function fail(text: string): CommandResult {
  return { kind: 'error', text }
}
