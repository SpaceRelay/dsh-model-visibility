/**
 * Client regression tests for the browser bundle against the DSH 0.3 seat.
 *
 * The real lib/client.js is evaluated with the platform externals it asks for.
 * The DSH host, settings form and snapshot store are deterministic in-memory
 * fakes: the store package's published JS depends on undeclared browser-side
 * packages (zustand/immer), so importing it directly would test the dev tree
 * instead of this plugin.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'

const BUNDLE_SOURCE = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const PLATFORM_EXTERNALS = ['@deepseek-ai/dsh-client-store', 'react', 'react/jsx-runtime']
const MODEL_NS = 'model-visibility'

/** The subset of the real snapshot store this controller uses. */
function createSnapshotStore(initial) {
  let state = initial
  const listeners = new Set()
  const commit = (next) => {
    state = next
    for (const listener of [...listeners]) listener(state)
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    update(mutator) {
      const draft = structuredClone(state)
      mutator(draft)
      commit(draft)
    },
    set(next) { commit(next) },
  }
}

/** Run the generated browser bundle through its real loader entry point. */
function loadBundle() {
  let definition
  const holder = {
    __ModuleLoader__: {
      load(entry) {
        assert.equal(definition, undefined, 'bundle must register once')
        definition = entry
      },
    },
  }
  // A local `window` binding keeps this in the host realm (no cross-realm prototypes).
  new Function('window', BUNDLE_SOURCE)(holder)
  assert.equal(definition?.id, 'dsh-model-visibility')
  assert.equal(typeof definition.factory, 'function')
  const requested = []
  const platform = {
    '@deepseek-ai/dsh-client-store': { createSnapshotStore },
    'react': React,
    'react/jsx-runtime': jsxRuntime,
  }
  const exported = definition.factory((id) => {
    requested.push(id)
    if (!Object.hasOwn(platform, id)) throw new Error(`Unexpected runtime require: ${id}`)
    return platform[id]
  })
  assert.equal(exported.name, 'dsh-model-visibility')
  assert.equal(typeof exported.apply, 'function')
  return { exported, requested }
}

const catalogFixture = () => [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    models: [
      { id: 'deepseek-chat', name: 'DeepSeek Chat', description: 'general', contextWindow: 128000 },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: 'reasoning' },
    ],
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    models: [
      { id: 'MiniMax-M3', name: 'MiniMax M3', reasoning: { efforts: ['low', 'high'] } },
    ],
  },
]

const minimaxHidden = { provider: 'minimax', model: 'MiniMax-M3', name: 'MiniMax M3' }
const flush = () => new Promise(resolve => setImmediate(resolve))
const findRow = (state, provider, model) => {
  const group = state.groups.find(candidate => candidate.id === provider)
  assert.ok(group, `missing provider ${provider}`)
  const row = group.models.find(candidate => candidate.id === model)
  assert.ok(row, `missing model ${provider}/${model}`)
  return row
}

/** The plugin's own settings namespace, backed by a plain in-memory section. */
class FakeConfigForm {
  constructor({ hidden = [], status = 'ready', writable = true } = {}) {
    this.document = { hidden: structuredClone(hidden) }
    this.status = status
    this.writable = writable
    this.listeners = new Set()
    this.writes = []
  }

  get listenerCount() { return this.listeners.size }

  getSnapshot() {
    return { status: this.status, writable: this.writable, value: structuredClone(this.document) }
  }

  subscribe(listener) {
    assert.equal(typeof listener, 'function')
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async set(key, value) {
    assert.equal(key, 'hidden')
    assert.ok(Array.isArray(value))
    this.writes.push(structuredClone(value))
    this.document = { ...this.document, [key]: structuredClone(value) }
    for (const listener of [...this.listeners]) listener()
  }
}

function createHarness(options = {}) {
  const form = new FakeConfigForm({
    hidden: options.initialHidden ?? [],
    status: options.status ?? 'ready',
    writable: options.writable ?? true,
  })
  let catalog = structuredClone(options.catalog ?? catalogFixture())
  let respond = options.respond
  const requests = []
  const subscriptions = new Map()
  const subscriptionEntries = []
  const effects = []
  const registrations = []
  const stats = { localeDisposals: 0, effectDisposals: 0 }
  let registeredLocale

  const h = {
    form,
    requests,
    subscriptions,
    subscriptionEntries,
    effects,
    registrations,
    stats,
    get catalog() { return catalog },
    setCatalog(next) { catalog = structuredClone(next) },
    /** A realistic RemoteResult<ModelCatalog> with the Host's hidden filter applied. */
    responseFor(source = catalog) {
      const hiddenKeys = new Set((form.document.hidden ?? []).map(entry => `${entry.provider}\0${entry.model}`))
      const sourceCopy = structuredClone(source)
      return {
        ok: true,
        value: {
          groups: sourceCopy.map(group => ({
            ...group,
            models: group.models.filter(model => !hiddenKeys.has(`${group.id}\0${model.id}`)),
          })),
        },
      }
    },
    setResponder(next) { respond = next },
    emit(event, ...args) {
      for (const entry of [...(subscriptions.get(event) ?? [])]) entry.handler(...args)
    },
  }

  const remote = {
    models: {
      async catalog(...args) {
        requests.push(args)
        if (respond) return await respond({ harness: h, form, args })
        return h.responseFor()
      },
    },
    // Deliberately no `session` namespace: DSH 0.3 removed remote.session.modelCatalog.
    $on(event, handler) {
      const entry = { event, handler, disposeCalls: 0 }
      if (!subscriptions.has(event)) subscriptions.set(event, new Set())
      subscriptions.get(event).add(entry)
      subscriptionEntries.push(entry)
      return () => {
        entry.disposeCalls += 1
        subscriptions.get(event).delete(entry)
      }
    },
  }
  h.remote = remote

  const ctx = {
    effect(callback, label) {
      const dispose = callback()
      assert.equal(typeof dispose, 'function', `effect ${label} must return its disposer`)
      effects.push({ label, dispose })
      return dispose
    },
    locale: {
      register(ns, dictionaries) {
        assert.equal(registeredLocale, undefined)
        registeredLocale = { ns, dictionaries }
        return () => { stats.localeDisposals += 1 }
      },
      bind(ns) {
        assert.equal(ns, registeredLocale.ns)
        return (key, params = {}) => {
          const template = registeredLocale.dictionaries.zh[key]
          assert.equal(typeof template, 'string', `missing zh locale key ${key}`)
          return template.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(params, name) ? String(params[name]) : match)
        }
      },
    },
    configForms: {
      get(ns) {
        assert.equal(ns, MODEL_NS)
        return form
      },
      whileServed(namespaces, callback) {
        assert.deepEqual([...namespaces], [MODEL_NS])
        const dispose = callback()
        assert.equal(typeof dispose, 'function')
        return dispose
      },
    },
    slots: {
      inject(name, callback) {
        assert.equal(name, 'settings.section')
        const dispose = callback()
        assert.equal(typeof dispose, 'function')
        return dispose
      },
      register(contribution, component) {
        const entry = { contribution, component, disposed: 0 }
        registrations.push(entry)
        return () => { entry.disposed += 1 }
      },
    },
    remote,
  }

  h.start = () => {
    const runtime = loadBundle()
    h.exported = runtime.exported
    h.requestedExternals = runtime.requested
    runtime.exported.apply(ctx)
    assert.equal(registrations.length, 1)
    h.registration = registrations[0]
    h.injected = h.registration.contribution.inject()
    h.controller = h.injected.controller
    h.snapshot = () => h.injected.hooks.snapshot.getSnapshot()
    let disposed = false
    h.dispose = () => {
      assert.equal(disposed, false, 'dispose must only run once')
      disposed = true
      for (const effect of [...effects].reverse()) {
        effect.dispose()
        stats.effectDisposals += 1
      }
    }
    return h
  }
  return h
}

test('bundle contract: DSH 0.3 inject seats and only platform externals', () => {
  const { exported, requested } = loadBundle()
  assert.deepEqual([...exported.inject], ['slots', 'locale', 'configForms', 'remote', 'remote.models'])
  assert.equal(exported.inject.includes('remote.session'), false)
  assert.deepEqual([...requested].sort(), [...PLATFORM_EXTERNALS].sort())
})

test('loads remote.models.catalog() without remote.session and unions the hidden entries', async () => {
  let releaseCatalog
  const gate = new Promise(resolve => { releaseCatalog = resolve })
  const h = createHarness({
    initialHidden: [minimaxHidden],
    respond: async ({ harness }) => { await gate; return harness.responseFor() },
  }).start()
  try {
    assert.equal('session' in h.remote, false)
    assert.equal(h.snapshot().phase, 'loading')
    assert.equal(h.requests.length, 1)
    assert.deepEqual(h.requests[0], [], 'models.catalog() takes no arguments')
    assert.equal(h.form.writes.length, 0)

    releaseCatalog()
    await flush()
    const state = h.snapshot()
    assert.equal(state.phase, 'ready')
    assert.equal(state.writable, true)
    assert.equal(state.total, 3)
    assert.equal(state.visible, 2)
    assert.deepEqual(state.groups.map(group => group.id), ['deepseek', 'minimax'])
    assert.deepEqual(findRow(state, 'deepseek', 'deepseek-chat'), {
      id: 'deepseek-chat', name: 'DeepSeek Chat', hidden: false,
    })
    assert.deepEqual(findRow(state, 'deepseek', 'deepseek-reasoner'), {
      id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', hidden: false,
    })
    // The Host filtered this row out of the catalog; the hidden list restores it for the card.
    assert.deepEqual(findRow(state, 'minimax', 'MiniMax-M3'), {
      id: 'MiniMax-M3', name: 'MiniMax M3', hidden: true,
    })
    assert.deepEqual(Object.keys(state.groups[0].models[0]).sort(), ['hidden', 'id', 'name'])
    assert.equal(h.registration.contribution.name, 'settings.section')
    assert.equal(h.registration.contribution.id, MODEL_NS)
    assert.equal(h.registration.contribution.order, 11)
    assert.equal(h.registration.contribution.label(), '模型可见性')
    assert.equal(h.injected.hooks.snapshot, h.controller.store)
    assert.equal(h.injected.t('visibleCount', { visible: state.visible, total: state.total }), '2 / 3 可见')
  } finally {
    if (h.dispose) h.dispose()
  }
})

test('toggle writes one hidden entry, refreshes the filtered catalog and can restore it', async () => {
  const h = createHarness().start()
  try {
    await flush()
    assert.equal(h.snapshot().visible, 3)
    assert.equal(h.requests.length, 1)

    await h.controller.toggle('deepseek', 'deepseek-chat', 'DeepSeek Chat', true)
    assert.deepEqual(h.form.writes, [[
      { provider: 'deepseek', model: 'deepseek-chat', name: 'DeepSeek Chat' },
    ]])
    assert.equal(h.requests.length, 2, 'a write must pull the catalog again')
    let state = h.snapshot()
    assert.equal(state.phase, 'ready')
    assert.equal(state.total, 3)
    assert.equal(state.visible, 2)
    assert.deepEqual(findRow(state, 'deepseek', 'deepseek-chat'), {
      id: 'deepseek-chat', name: 'DeepSeek Chat', hidden: true,
    })
    assert.deepEqual(findRow(state, 'deepseek', 'deepseek-reasoner'), {
      id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', hidden: false,
    })

    await h.controller.toggle('deepseek', 'deepseek-chat', 'DeepSeek Chat', false)
    assert.deepEqual(h.form.writes.at(-1), [])
    assert.equal(h.requests.length, 3)
    state = h.snapshot()
    assert.equal(state.total, 3)
    assert.equal(state.visible, 3)
    assert.deepEqual(findRow(state, 'deepseek', 'deepseek-chat'), {
      id: 'deepseek-chat', name: 'DeepSeek Chat', hidden: false,
    })
  } finally {
    h.dispose()
  }
})

test('provider batch toggles use the catalog/hidden union, keep other providers and resetAll clears', async () => {
  const h = createHarness().start()
  try {
    await flush()
    await h.controller.toggle('minimax', minimaxHidden.model, minimaxHidden.name, true)
    assert.deepEqual(h.form.writes[0], [minimaxHidden])
    assert.equal(h.snapshot().visible, 2)

    await h.controller.toggleProvider('deepseek', true)
    assert.deepEqual(h.form.writes[1], [
      minimaxHidden,
      { provider: 'deepseek', model: 'deepseek-chat', name: 'DeepSeek Chat' },
      { provider: 'deepseek', model: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
    ])
    let state = h.snapshot()
    assert.equal(state.phase, 'ready')
    assert.equal(state.total, 3)
    assert.equal(state.visible, 0)
    for (const group of state.groups) {
      assert.equal(group.models.every(model => model.hidden), true, `provider ${group.id}`)
    }
    assert.deepEqual(findRow(state, 'deepseek', 'deepseek-chat'), {
      id: 'deepseek-chat', name: 'DeepSeek Chat', hidden: true,
    })
    assert.deepEqual(findRow(state, 'deepseek', 'deepseek-reasoner'), {
      id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', hidden: true,
    })

    // The filtered catalog now has no visible DeepSeek model; rows must come from the hidden union.
    await h.controller.toggleProvider('deepseek', false)
    assert.deepEqual(h.form.writes[2], [minimaxHidden])
    state = h.snapshot()
    assert.equal(state.total, 3)
    assert.equal(state.visible, 2, 'DeepSeek is visible again; only MiniMax stays hidden')
    assert.equal(findRow(state, 'deepseek', 'deepseek-chat').hidden, false)
    assert.equal(findRow(state, 'deepseek', 'deepseek-reasoner').hidden, false)
    assert.equal(findRow(state, 'minimax', 'MiniMax-M3').hidden, true)

    await h.controller.resetAll()
    assert.deepEqual(h.form.writes[3], [])
    assert.equal(h.requests.length, 5)
    state = h.snapshot()
    assert.equal(state.phase, 'ready')
    assert.equal(state.total, 3)
    assert.equal(state.visible, 3)
    assert.equal(state.groups.every(group => group.models.every(model => !model.hidden)), true)
  } finally {
    h.dispose()
  }
})

test('maps a failed catalog result to phase error and a successful retry clears it', async () => {
  let attempt = 0
  const h = createHarness({
    respond: async ({ harness }) => {
      attempt += 1
      if (attempt === 1) {
        return { ok: false, error: { code: 'llm/provider-unavailable', message: 'provider catalog temporarily unavailable' } }
      }
      return harness.responseFor()
    },
  }).start()
  try {
    await flush()
    let state = h.snapshot()
    assert.equal(state.phase, 'error')
    assert.equal(state.error, 'llm/provider-unavailable: provider catalog temporarily unavailable')
    assert.equal(state.writable, true)
    assert.equal(state.total, 0)
    assert.equal(state.visible, 0)
    assert.deepEqual(state.groups, [])
    assert.equal(h.requests.length, 1)

    await h.controller.load()
    assert.equal(h.requests.length, 2)
    state = h.snapshot()
    assert.equal(state.phase, 'ready')
    assert.equal(state.error, undefined)
    assert.equal(state.total, 3)
    assert.equal(state.visible, 3)
  } finally {
    h.dispose()
  }
})

test('refreshes on every model invalidation channel and ignores its own settings echo', async () => {
  const h = createHarness().start()
  try {
    await flush()
    const expectedEvents = [
      'llm/adapters-updated',
      'llm/models-updated',
      'settings/document-updated',
      'credentials/record-updated',
      'credentials/reference-updated',
    ]
    assert.deepEqual([...h.subscriptions.keys()].sort(), [...expectedEvents].sort())
    for (const entries of h.subscriptions.values()) assert.equal(entries.size, 1)
    assert.equal(h.requests.length, 1)

    h.catalog[0].models[0].name = 'DeepSeek Chat Renamed'
    h.emit('settings/document-updated', 'llm-providers')
    await flush()
    assert.equal(h.requests.length, 2, 'another settings document invalidates the catalog')
    assert.equal(findRow(h.snapshot(), 'deepseek', 'deepseek-chat').name, 'DeepSeek Chat Renamed')

    h.catalog[0].models[0].name = 'Must not be fetched'
    h.emit('settings/document-updated', MODEL_NS)
    await flush()
    assert.equal(h.requests.length, 2, 'the plugin own settings echo must not refetch')
    assert.equal(findRow(h.snapshot(), 'deepseek', 'deepseek-chat').name, 'DeepSeek Chat Renamed')

    let expectedRequests = 2
    for (const event of ['llm/adapters-updated', 'llm/models-updated', 'credentials/record-updated', 'credentials/reference-updated']) {
      const renamed = `DeepSeek Chat via ${event}`
      h.catalog[0].models[0].name = renamed
      h.emit(event, { reason: 'test' })
      await flush()
      expectedRequests += 1
      assert.equal(h.requests.length, expectedRequests, event)
      assert.equal(findRow(h.snapshot(), 'deepseek', 'deepseek-chat').name, renamed, event)
    }
  } finally {
    h.dispose()
  }
})

test('a stale catalog response cannot overwrite a newer refresh', async () => {
  const pending = []
  const h = createHarness({
    respond: () => new Promise((resolve, reject) => { pending.push({ resolve, reject }) }),
  }).start()
  try {
    assert.equal(pending.length, 1)
    const oldResponse = h.responseFor()
    h.catalog[0].models[0].name = 'Fresh DeepSeek Chat'
    h.emit('llm/models-updated')
    assert.equal(pending.length, 2)

    pending[1].resolve(h.responseFor())
    await flush()
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(findRow(h.snapshot(), 'deepseek', 'deepseek-chat').name, 'Fresh DeepSeek Chat')

    pending[0].resolve(oldResponse)
    await flush()
    assert.equal(findRow(h.snapshot(), 'deepseek', 'deepseek-chat').name, 'Fresh DeepSeek Chat')
    assert.equal(h.snapshot().phase, 'ready')
  } finally {
    h.dispose()
  }
})

test('dispose unregisters the section, form listener, locale and all five subscriptions', async () => {
  const h = createHarness().start()
  await flush()
  assert.equal(h.form.listenerCount, 1)
  assert.equal(h.subscriptionEntries.length, 5)
  assert.equal(h.registration.disposed, 0)
  assert.equal(h.stats.localeDisposals, 0)

  h.dispose()
  assert.equal(h.registration.disposed, 1)
  assert.equal(h.form.listenerCount, 0)
  assert.equal(h.stats.localeDisposals, 1)
  assert.equal(h.stats.effectDisposals, h.effects.length)
  for (const entry of h.subscriptionEntries) assert.equal(entry.disposeCalls, 1, entry.event)
  for (const [event, entries] of h.subscriptions) assert.equal(entries.size, 0, event)

  const before = h.requests.length
  h.emit('llm/models-updated')
  await h.form.set('hidden', [minimaxHidden])
  await flush()
  assert.equal(h.requests.length, before, 'a disposed controller must ignore events and form writes')
})
