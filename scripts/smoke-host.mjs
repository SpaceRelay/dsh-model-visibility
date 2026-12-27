/**
 * Host-half smoke test (not shipped): boots the built plugin under a bare
 * cordis Context with a stub `llm` service and no Settings service, then
 * checks the volatile config parse, the catalog filter, and the unload
 * restore. Run: node scripts/smoke-host.mjs
 */
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../lib/index.js'

const CATALOG = {
  deepseek: [
    { id: 'deepseek-chat', name: 'DeepSeek Chat' },
    { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
  ],
  minimax: [{ id: 'MiniMax-M3', name: 'MiniMax M3' }],
}

const root = new Context()
// The real LlmRuntime exposes listModels on its PROTOTYPE (class instance);
// the plugin's shadow/restore dance relies on that. Mirror it with a class.
class StubLlm {
  async listModels(provider) {
    return CATALOG[provider] ?? []
  }
}
root.provide('llm', new StubLlm())

// No `settings` service on purpose: the auto-page policy child must stay
// pending without blocking the catalog filter.
const fiber = root.plugin(plugin, {
  hidden: [{ provider: 'deepseek', model: 'deepseek-chat', name: 'DeepSeek Chat' }],
})
await fiber.await()

// The volatile field parses into a stable reference with schema defaults.
const parsed = plugin.Config({ hidden: [] })
assert.equal(typeof parsed.hidden.get, 'function', 'volatile field parses into a reference')

const llm = root.get('llm')

const deepseek = await llm.listModels('deepseek')
assert.deepEqual(deepseek.map(m => m.id), ['deepseek-reasoner'], 'hidden model filtered out')

const minimax = await llm.listModels('minimax')
assert.deepEqual(minimax.map(m => m.id), ['MiniMax-M3'], 'other providers untouched')

// Cordis 4.2 keeps the resolved plain view on `fiber.config`; the live
// volatile references sit on the fiber's effectiveConfig. Commit into that
// reference the way the 0.3 Loader does (_commitVolatile), without remounting.
const { updateVolatile, volatileEntries } = await import('@deepseek-ai/cosmokit')
const runtime = fiber.ctx.fiber
const uid = runtime.uid
const refs = volatileEntries(runtime.effectiveConfig)
assert.deepEqual(refs.map(({ path }) => path), [['hidden']], 'hidden is the running volatile reference')
const candidate = runtime.resolveConfig({ hidden: [{ provider: 'minimax', model: 'MiniMax-M3', name: 'MiniMax M3' }] })
assert.notEqual(candidate.hidden, refs[0].ref, 'candidate parses into a fresh reference')
assert.equal(runtime.effectiveConfig.hidden.get()[0].model, 'deepseek-chat', 'running reference still holds the original value')
updateVolatile(refs[0].ref, candidate.hidden)
assert.equal(fiber.ctx.fiber.uid, uid, 'volatile commit did not remount the plugin')
assert.deepEqual(fiber.ctx.fiber.effectiveConfig.hidden.get().map(e => e.model), ['MiniMax-M3'], 'running reference now holds the committed value')
const after = await llm.listModels('minimax')
assert.deepEqual(after.map(m => m.id), [], 'in-place volatile commit filters new entries')

// Unload restores the prototype lookup.
await fiber.dispose()
const restored = await root.get('llm').listModels('minimax')
assert.deepEqual(restored.map(m => m.id), ['MiniMax-M3'], 'dispose restores the original catalog')

console.log('smoke-host: all assertions passed')
