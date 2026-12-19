import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { apply as applyTools } from '../lib/index.js'
import { inject as coordinatorServices } from '../lib/copilot.js'
import { defaults } from '../lib/copilot-settings.js'
import { apply as applyRules } from '../lib/rules.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = name => readFile(path.join(root, name), 'utf8')
const patch = await read('cordis.patch.yml')
const pkg = JSON.parse(await read('package.json'))

test('bundle exports ESM entry points with no runtime dependencies', () => {
  assert.equal(pkg.type, 'module')
  assert.deepEqual(pkg.dependencies ?? {}, {})
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.exports['./rules'], './lib/rules.js')
  assert.equal(pkg.exports['./model'], './lib/model.js')
  assert.equal(pkg.exports['./image-offload'], './lib/image-offload.js')
})

test('coordinator uses only control services and desktop control settings', () => {
  assert.deepEqual(coordinatorServices, ['agents', 'agentPresets', 'sessionController', 'tokenMeter', 'configEditor', 'webServer'])
  assert.deepEqual(Object.keys(defaults), ['enabled', 'defaultEffort', 'maxRetainedImages', 'keepRecentImages',
    'compactTokenThreshold', 'maxTurnsSinceCompact', 'voiceHotkey', 'voiceTriggerMode'])
  assert.deepEqual([...patch.matchAll(/^    - id: (.+)$/gm)].map(m => m[1]), ['cua-preset-tools', 'cua-plan-engine',
    'cua-copilot-settings', 'cua-copilot', 'cua-preset-model', 'cua-preset-image-offload', 'preset-cua'])
})

test('patch inserts the custom preset with literal bilingual roster copy and required plugins', () => {
  assert.match(patch, /id: preset-cua\s+name: '@deepseek-ai\/dsh-agent-preset'\s+config:\s+id: cua/)
  assert.match(patch, /name: 操控电脑/)
  assert.match(patch, /description: 后台优先[^\n]+Background-first/)
  assert.match(patch, /id: cua-preset-model\s+name: '@local\/dsh-preset-cua\/model'/)
  assert.match(patch, /id: cua-preset-image-offload\s+name: '@local\/dsh-preset-cua\/image-offload'/)
  assert.match(patch, /id: cua-helper-tools\s+name: '@local\/dsh-preset-cua\/tools'/)
  assert.match(patch, /id: tool-ask-user\s+name: '@deepseek-ai\/dsh-tool-ask-user'/)
  assert.match(patch, /allow: \[cua_run_code, ask_user_question, cua_draw_path, cua_find_color, cua_ocr, cua_act, cua_wait_settle, cua_run_plan\]/)
  assert.match(patch, /maxRetainedImages: 10/)
  assert.match(patch, /keepRecentImages: 2/)
})

test('preset composes a compact batching persona without inherited coding or web tools', async () => {
  const preset = patch.split('id: preset-cua')[1]
  assert.match(preset, /id: persona/)
  assert.match(preset, /cua\.getApp\(selector\)/)
  assert.match(preset, /getAccessibilityTree\(\{ showDiff: true \}\)/)
  assert.match(preset, /one call/)
  assert.match(preset, /cua_draw_path/)
  assert.match(preset, /cua_find_color/)
  assert.match(preset, /cua_ocr/)
  assert.match(preset, /cua_act/)
  assert.match(preset, /cua_wait_settle/)
  assert.doesNotMatch(preset, /tool-(?:bash|fs|git|worktree|subagent|web)/)
  assert.doesNotMatch(preset, /persona[\s\S]*?complete: true/)
  assert.match(await read('lib/index.js'), /allow: \['ask_user_question', 'cua_draw_path', 'cua_find_color', 'cua_ocr', 'cua_act', 'cua_wait_settle', 'cua_run_plan'\]/)
  assert.doesNotMatch(await read('lib/index.js'), /allow: \[[^\]]*cua_run_code/)
})

test('CUA tool masking tracks created agents, preset switches, disposal, and unload', () => {
  const listeners = new Map(), restricted = [], agents = new Map()
  let unload
  const ctx = {
    tools: { guard() {} },
    agents: { list: () => [...agents.values()], get: id => agents.get(id) },
    agentPresets: { composedPreset: agentCtx => agentCtx.preset },
    on: (name, fn) => listeners.set(name, fn),
    effect: fn => { unload = fn() },
  }
  applyTools(ctx)
  const agent = (id, preset) => {
    const state = { preset, active: false }
    agents.set(id, { id, ctx: state, ctxTools: null })
    agents.get(id).ctx.get = service => {
      assert.equal(service, 'tools')
      return { restrict: options => {
        assert.deepEqual(options, { allow: ['ask_user_question', 'cua_draw_path', 'cua_find_color', 'cua_ocr', 'cua_act', 'cua_wait_settle', 'cua_run_plan'] })
        state.active = true
        const record = { id, state, disposed: false }
        restricted.push(record)
        return () => { state.active = false; record.disposed = true }
      } }
    }
    return agents.get(id)
  }
  const a = agent('a', 'cua'), b = agent('b', 'standard')
  listeners.get('agent/created')({ agent: a })
  listeners.get('agent/created')({ agent: b })
  assert.equal(a.ctx.active, true)
  assert.equal(b.ctx.active, false)
  a.ctx.preset = 'standard'
  listeners.get('agent-preset/selected')('a')
  assert.equal(a.ctx.active, false)
  a.ctx.preset = 'cua'
  listeners.get('agent-preset/selected')('a')
  assert.equal(a.ctx.active, true)
  listeners.get('agent/disposed')({ agent: a })
  assert.equal(a.ctx.active, false)
  unload()
  assert.equal(restricted.every(r => r.disposed), true)
})

test('prompt assembly adds the complete native computer-use skill without a separate tool turn', async () => {
  let listener
  const content = 'Mandatory native CUA safety rules.'
  const ctx = {
    systemPrompt: { getSectionOrder: name => { assert.equal(name, 'TOOL_COMPUTER_USE'); return 3000 } },
    skills: { get: async (name, options) => {
      assert.equal(name, 'computer-use')
      assert.ok(options.signal)
      return { provider: 'dsh-cua', content }
    } },
    on: (event, handler) => { assert.equal(event, 'system-prompt/assemble'); listener = handler },
  }
  applyRules(ctx)
  const base = { sections: [{ name: 'base', text: 'Existing prompt' }] }
  const result = await listener(base, { signal: new AbortController().signal }, async () => base)
  const rules = result.sections.at(-1)
  assert.equal(rules.name, 'cua-preset:rules')
  assert.equal(rules.order, 3000); assert.equal(rules.interpolate, false)
  assert.ok(rules.text.startsWith(content))
  assert.match(rules.text, /cua_run_plan/)
  ctx.skills.get = async () => ({ provider: 'other', content })
  await assert.rejects(listener(base, {}, async () => base), /offerSkill: true/)
})
