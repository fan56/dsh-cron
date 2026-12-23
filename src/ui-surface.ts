/**
 * Optional Tier-A declarative UI integration for `ctx.uiSurface` (ADR-0015).
 *
 * Zero runtime dependencies: uses structural typing only so headless, web,
 * Feishu, and `dsh-tui-pi` hosts remain completely unaffected. When
 * `ctx.uiSurface` is absent, `mountUiSurface()` returns a safe no-op handle.
 *
 * @module @aiwayds/dsh-cron/ui-surface
 */

import { nextOccurrence } from './rule.ts'
import type { CronTask } from './types.ts'

export type UiTone = 'base' | 'muted' | 'accent' | 'success' | 'warning' | 'danger' | 'code'

export interface UiDisposable {
  dispose(): void
}

export interface UiActionSpec {
  readonly id: string
  readonly label: string
  readonly tone?: 'primary' | 'ghost' | 'danger'
}

export interface UiStatusSpec {
  readonly id: string
  readonly text: string
  readonly tone?: UiTone
  readonly priority?: number
  readonly align?: 'left' | 'right'
}

export type UiBlockSpec =
  | { readonly type: 'text'; readonly text: string; readonly tone?: UiTone; readonly bold?: boolean }
  | { readonly type: 'badges'; readonly items: readonly { readonly label: string; readonly tone?: UiTone }[] }
  | { readonly type: 'kv'; readonly rows: readonly { readonly key: string; readonly value: string; readonly tone?: UiTone }[] }
  | { readonly type: 'progress'; readonly label?: string; readonly done: number; readonly total: number; readonly detail?: string }
  | { readonly type: 'table'; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: 'tabs'; readonly activeId?: string; readonly tabs: readonly { readonly id: string; readonly title: string; readonly body: readonly UiBlockSpec[] }[] }

export interface UiPanelRegistration {
  readonly id: string
  readonly title: string
  readonly size?: 'medium' | 'large' | 'xlarge' | 'full'
  readonly blocks?: readonly UiBlockSpec[]
  readonly actions?: readonly UiActionSpec[]
  onAction?(actionId: string, payload?: unknown, sessionId?: string): unknown | Promise<unknown>
}

export interface UiSurfaceLike {
  forPlugin?(pluginId: string): UiSurfaceLike
  registerStatus(def: UiStatusSpec): UiDisposable
  registerPanel(def: UiPanelRegistration): UiDisposable
  openPanel(panelId: string, params?: Record<string, unknown>): void
  updatePanel(panelId: string, patch: { title?: string; blocks?: readonly UiBlockSpec[]; actions?: readonly UiActionSpec[] }): void
  toast(message: string, tone?: UiTone): void
}

export interface MountedUiSurface {
  readonly active: boolean
  refresh(): void
  openPanel(): void
  dispose(): void
}

const PLUGIN_ID = '@aiwayds/dsh-cron'
const STATUS_ID = 'jobs'
const PANEL_ID = 'jobs'

function formatSchedule(task: CronTask): string {
  return task.selector.kind === 'cron'
    ? task.selector.cron
    : `every ${task.selector.everySeconds}s`
}

function formatUtcTime(ms: number | null): string {
  if (ms === null || ms <= 0) return '—'
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')}Z`
}

function formatShortNext(ms: number, nowMs: number): string {
  const iso = new Date(ms).toISOString()
  const nowIso = new Date(nowMs).toISOString()
  return iso.slice(0, 10) === nowIso.slice(0, 10)
    ? `${iso.slice(11, 16)}Z`
    : `${iso.slice(5, 10)} ${iso.slice(11, 16)}Z`
}

function computeNextFire(tasks: readonly CronTask[]): number | null {
  let earliest: number | null = null
  for (const task of tasks) {
    let candidate: number | null
    try {
      candidate = nextOccurrence(task, task.cursorAt)
    } catch {
      candidate = null
    }
    if (candidate === null) continue
    if (earliest === null || candidate < earliest) earliest = candidate
  }
  return earliest
}

/** Probe for an optional `ctx.uiSurface` service without declaring a hard inject. */
export function resolveUiSurface(ctx: unknown): UiSurfaceLike | undefined {
  if (ctx === null || typeof ctx !== 'object') return undefined
  const host = ctx as { get?(name: string): unknown; uiSurface?: unknown }
  let candidate: unknown
  try {
    candidate = host.get?.('uiSurface')
  } catch {
    candidate = undefined
  }
  if (candidate === undefined) {
    try {
      candidate = host.uiSurface
    } catch {
      candidate = undefined
    }
  }
  if (candidate === null || typeof candidate !== 'object') return undefined
  const svc = candidate as Partial<UiSurfaceLike>
  if (
    typeof svc.registerStatus !== 'function' ||
    typeof svc.registerPanel !== 'function' ||
    typeof svc.openPanel !== 'function' ||
    typeof svc.updatePanel !== 'function'
  ) {
    return undefined
  }
  if (typeof svc.forPlugin === 'function') {
    const scoped = svc.forPlugin(PLUGIN_ID)
    if (scoped && typeof scoped === 'object') return scoped
  }
  return svc as UiSurfaceLike
}

/** Build the compact right-aligned status pill for active cron jobs. */
export function buildCronStatusSpec(tasks: readonly CronTask[], nowMs: number): UiStatusSpec {
  const count = tasks.length
  if (count === 0) {
    return {
      id: STATUS_ID,
      text: '0 jobs',
      tone: 'muted',
      priority: 5,
      align: 'right',
    }
  }
  const nextFire = computeNextFire(tasks)
  const label = count === 1 ? '1 job' : `${count} jobs`
  const text = nextFire === null ? label : `${label} · next ${formatShortNext(nextFire, nowMs)}`
  return {
    id: STATUS_ID,
    text,
    tone: 'accent',
    priority: 5,
    align: 'right',
  }
}

/** Build the 2-tab declarative panel blocks (`Jobs` table, `Summary` kv). */
export function buildCronPanelBlocks(tasks: readonly CronTask[]): UiBlockSpec[] {
  const total = tasks.length
  const active = tasks.length
  const paused = 0
  const nextFire = computeNextFire(tasks)

  const jobsBody: UiBlockSpec[] = total > 0
    ? [
        {
          type: 'table',
          columns: ['ID', 'Schedule', 'Status', 'Last Run'],
          rows: tasks.map((task) => [
            task.id,
            formatSchedule(task),
            task.recurring ? 'active (recurring)' : 'active (one-shot)',
            task.lastFiredAt === 0 ? 'never' : formatUtcTime(task.lastFiredAt),
          ]),
        },
      ]
    : [{ type: 'text', text: 'No active cron jobs.', tone: 'muted' }]

  const summaryBody: UiBlockSpec[] = [
    {
      type: 'badges',
      items: [
        { label: `${active} active`, tone: active > 0 ? 'success' : 'muted' },
        { label: `${paused} paused`, tone: 'muted' },
      ],
    },
    {
      type: 'kv',
      rows: [
        { key: 'Total', value: String(total) },
        { key: 'Active', value: String(active), tone: active > 0 ? 'success' : 'muted' },
        { key: 'Paused', value: String(paused), tone: 'muted' },
        { key: 'Next Fire', value: formatUtcTime(nextFire), tone: nextFire === null ? 'muted' : 'accent' },
      ],
    },
  ]

  return [
    {
      type: 'tabs',
      activeId: 'jobs',
      tabs: [
        { id: 'jobs', title: 'Jobs', body: jobsBody },
        { id: 'summary', title: 'Summary', body: summaryBody },
      ],
    },
  ]
}

const NOOP_SURFACE: MountedUiSurface = Object.freeze({
  active: false,
  refresh() {},
  openPanel() {},
  dispose() {},
})

/**
 * Mount the status pill and tabbed `Cron Jobs` panel when `ctx.uiSurface` exists.
 * Always fails open: any host UI error is swallowed so scheduling never breaks.
 */
export function mountUiSurface(options: {
  ctx: unknown
  listTasks: () => readonly CronTask[]
  now: () => number
}): MountedUiSurface {
  const surface = resolveUiSurface(options.ctx)
  if (!surface) return NOOP_SURFACE

  let statusHandle: UiDisposable | undefined
  let panelHandle: UiDisposable | undefined
  let disposed = false

  const readTasks = (): readonly CronTask[] => {
    try {
      return options.listTasks()
    } catch {
      return []
    }
  }

  const refresh = (): void => {
    if (disposed) return
    try {
      const nowMs = options.now()
      const tasks = readTasks()
      statusHandle?.dispose()
      statusHandle = surface.registerStatus(buildCronStatusSpec(tasks, nowMs))
      surface.updatePanel(PANEL_ID, {
        blocks: buildCronPanelBlocks(tasks),
      })
    } catch {
      // UI refresh must never interfere with cron scheduling.
    }
  }

  try {
    const nowMs = options.now()
    const tasks = readTasks()
    statusHandle = surface.registerStatus(buildCronStatusSpec(tasks, nowMs))
    panelHandle = surface.registerPanel({
      id: PANEL_ID,
      title: 'Cron Jobs',
      size: 'large',
      blocks: buildCronPanelBlocks(tasks),
      actions: [{ id: 'refresh', label: 'Refresh', tone: 'primary' }],
      onAction(actionId) {
        if (actionId === 'refresh') {
          refresh()
          return { refreshed: true }
        }
        return { ignored: actionId }
      },
    })
  } catch {
    statusHandle?.dispose()
    panelHandle?.dispose()
    return NOOP_SURFACE
  }

  return {
    active: true,
    refresh,
    openPanel() {
      if (disposed) return
      refresh()
      try {
        surface.openPanel(PANEL_ID)
      } catch {
        // Ignore host open errors.
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      statusHandle?.dispose()
      panelHandle?.dispose()
    },
  }
}
