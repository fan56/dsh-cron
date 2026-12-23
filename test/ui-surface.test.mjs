import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../lib/index.js'
import {
  buildCronPanelBlocks,
  buildCronStatusSpec,
  mountUiSurface,
  resolveUiSurface,
} from '../lib/ui-surface.js'

const NOW = new Date('2026-12-23T12:00:00Z').getTime()

function makeTask(overrides = {}) {
  return {
    id: 'a1b2c3d4',
    selector: { kind: 'every', everySeconds: 600 },
    prompt: 'check CI status',
    recurring: true,
    attach: 'creator',
    sessionId: 'sess-1',
    deliveryPolicy: 'followup',
    executionMode: 'sub-agent',
    createdAt: NOW - 600_000,
    startAt: NOW - 600_000,
    windowEnd: NOW + 3_600_000,
    cursorAt: NOW,
    lastFiredAt: NOW - 60_000,
    createdBy: 'sess-1',
    fires: [],
    ...overrides,
  }
}

function makeStubSurface() {
  const statuses = new Map()
  const panels = new Map()
  const opened = []
  let disposed = 0
  const surface = {
    registerStatus(def) {
      statuses.set(def.id, def)
      return {
        dispose() {
          statuses.delete(def.id)
          disposed += 1
        },
      }
    },
    registerPanel(def) {
      panels.set(def.id, def)
      return {
        dispose() {
          panels.delete(def.id)
          disposed += 1
        },
      }
    },
    openPanel(panelId) {
      opened.push(panelId)
    },
    updatePanel(panelId, patch) {
      const prev = panels.get(panelId)
      if (!prev) return
      panels.set(panelId, { ...prev, ...patch })
    },
    toast() {},
  }
  return { surface, statuses, panels, opened, getDisposed: () => disposed }
}

const config = {
  fireHistoryLimit: { get: () => 7 },
  historyLimit: { get: () => 50 },
  tickIntervalMs: { get: () => 15000 },
  storageDir: { get: () => '' },
}

test('absent ctx.uiSurface returns a safe no-op handle and /cron ui falls back to text', async () => {
  const handle = mountUiSurface({
    ctx: {},
    listTasks: () => [makeTask()],
    now: () => NOW,
  })
  assert.equal(handle.active, false)
  handle.refresh()
  handle.openPanel()
  handle.dispose()

  const registeredCommands = []
  const ctx = {
    skills: { registerProvider() {} },
    effect() {},
    inject(deps, fn) {
      if (deps.includes('commands')) {
        fn({
          commands: {
            register(def) {
              registeredCommands.push(def)
              return () => {}
            },
          },
          effect(eff) {
            eff()
          },
        })
      }
    },
    on() {
      return () => {}
    },
    logger: { info() {}, warn() {} },
  }
  await apply(ctx, config)
  assert.equal(registeredCommands.length, 1)
  const res = await registeredCommands[0].handler({ rawInput: 'ui', signal: new AbortController().signal })
  assert.equal(res.kind, 'success')
  assert.match(res.text, /当前没有定时任务/)
})

test('resolveUiSurface guards direct property access and scopes via forPlugin', () => {
  const throwingCtx = {
    get() {
      return undefined
    },
    get uiSurface() {
      throw new Error('cannot get property "uiSurface" without inject')
    },
  }
  assert.equal(resolveUiSurface(throwingCtx), undefined)

  const seen = []
  const base = makeStubSurface().surface
  const scoped = makeStubSurface().surface
  base.forPlugin = (pluginId) => {
    seen.push(pluginId)
    return scoped
  }
  const resolved = resolveUiSurface({
    get(name) {
      return name === 'uiSurface' ? base : undefined
    },
  })
  assert.equal(resolved, scoped)
  assert.deepEqual(seen, ['@aiwayds/dsh-cron'])
})

test('buildCronStatusSpec and buildCronPanelBlocks render expected status pill and 2-tab blocks', () => {
  const emptyStatus = buildCronStatusSpec([], NOW)
  assert.equal(emptyStatus.id, 'jobs')
  assert.equal(emptyStatus.text, '0 jobs')
  assert.equal(emptyStatus.tone, 'muted')

  const tasks = [
    makeTask({ id: '11111111', selector: { kind: 'every', everySeconds: 600 }, lastFiredAt: 0 }),
    makeTask({ id: '22222222', selector: { kind: 'cron', cron: '0 9 * * *' }, recurring: false }),
  ]
  const status = buildCronStatusSpec(tasks, NOW)
  assert.equal(status.id, 'jobs')
  assert.match(status.text, /^2 jobs · next \d{2}:\d{2}Z$/)
  assert.equal(status.tone, 'accent')

  const blocks = buildCronPanelBlocks(tasks)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'tabs')
  assert.deepEqual(
    blocks[0].tabs.map((t) => t.title),
    ['Jobs', 'Summary'],
  )

  const jobsTable = blocks[0].tabs[0].body.find((b) => b.type === 'table')
  assert.ok(jobsTable)
  assert.deepEqual(jobsTable.columns, ['ID', 'Schedule', 'Status', 'Last Run'])
  assert.equal(jobsTable.rows.length, 2)
  assert.deepEqual(jobsTable.rows[0].slice(0, 4), ['11111111', 'every 600s', 'active (recurring)', 'never'])
  assert.equal(jobsTable.rows[1][0], '22222222')
  assert.equal(jobsTable.rows[1][1], '0 9 * * *')
  assert.equal(jobsTable.rows[1][2], 'active (one-shot)')

  const summaryKv = blocks[0].tabs[1].body.find((b) => b.type === 'kv')
  assert.ok(summaryKv)
  const kvMap = Object.fromEntries(summaryKv.rows.map((r) => [r.key, r.value]))
  assert.equal(kvMap.Total, '2')
  assert.equal(kvMap.Active, '2')
  assert.equal(kvMap.Paused, '0')
  assert.notEqual(kvMap['Next Fire'], '—')
})

test('mountUiSurface registers status + panel, dispatches refresh action, opens panel, and disposes cleanly', () => {
  const stub = makeStubSurface()
  let tasks = []
  const handle = mountUiSurface({
    ctx: {
      get(name) {
        return name === 'uiSurface' ? stub.surface : undefined
      },
    },
    listTasks: () => tasks,
    now: () => NOW,
  })
  assert.equal(handle.active, true)
  assert.equal(stub.statuses.get('jobs')?.text, '0 jobs')
  const panel = stub.panels.get('jobs')
  assert.equal(panel?.title, 'Cron Jobs')
  assert.equal(panel?.actions?.[0]?.id, 'refresh')

  tasks = [makeTask()]
  const res = panel.onAction('refresh')
  assert.deepEqual(res, { refreshed: true })
  assert.match(stub.statuses.get('jobs')?.text ?? '', /^1 job · next /)
  const refreshedTable = stub.panels.get('jobs').blocks[0].tabs[0].body.find((b) => b.type === 'table')
  assert.equal(refreshedTable?.rows.length, 1)

  assert.deepEqual(panel.onAction('unknown'), { ignored: 'unknown' })

  handle.openPanel()
  assert.deepEqual(stub.opened, ['jobs'])

  handle.dispose()
  assert.equal(stub.statuses.size, 0)
  assert.equal(stub.panels.size, 0)
  assert.ok(stub.getDisposed() >= 2)

  // Post-dispose calls are no-ops.
  handle.refresh()
  handle.openPanel()
  handle.dispose()
  assert.equal(stub.statuses.size, 0)
  assert.equal(stub.panels.size, 0)
})

test('apply wires /cron ui openPanel and disposes uiSurface on unload', async () => {
  const stub = makeStubSurface()
  const registeredCommands = []
  const cleanups = []
  const ctx = {
    get(name) {
      return name === 'uiSurface' ? stub.surface : undefined
    },
    skills: { registerProvider() {} },
    effect(fn, label) {
      if (label === 'dsh-cron: ui-surface') {
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      }
    },
    inject(deps, fn) {
      if (deps.includes('commands')) {
        fn({
          commands: {
            register(def) {
              registeredCommands.push(def)
              return () => {}
            },
          },
          effect(eff) {
            eff()
          },
        })
      }
    },
    on() {
      return () => {}
    },
    logger: { info() {}, warn() {} },
  }
  await apply(ctx, config)
  assert.equal(stub.statuses.has('jobs'), true)
  assert.equal(stub.panels.has('jobs'), true)

  const res = await registeredCommands[0].handler({ rawInput: 'ui', signal: new AbortController().signal })
  assert.equal(res.kind, 'success')
  assert.deepEqual(stub.opened, ['jobs'])

  for (const cleanup of cleanups) cleanup()
  assert.equal(stub.statuses.size, 0)
  assert.equal(stub.panels.size, 0)
})
