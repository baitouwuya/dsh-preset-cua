import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

test('native widget handshakes and applies every warm mode without requesting microphone access', { skip: process.platform !== 'darwin' }, () => {
  const modes = ['always', 'smart', 'off']
  const commands = [...modes.map(micWarmMode => ({ type: 'settings', enabled: micWarmMode === 'off', floatingWidget: true, pttHotkey: 'off', micWarmMode })), { type: 'approval', approval: {
    id: 'test', title: 'Test · no permission requested', detail: 'NDJSON fixture', options: [{ id: 'deny', label: '拒绝', role: 'deny' }],
  } }, { type: 'approval_feedback', requestId: 'test', message: 'Test' }, { type: 'approval', approval: null }, { type: 'quit' }]
  const path = fileURLToPath(new URL('../bin/cua-voice-widget-macos', import.meta.url))
  const result = spawnSync(path, { input: commands.map(msg => JSON.stringify(msg)).join('\n') + '\n', encoding: 'utf8', timeout: 5000 })
  assert.equal(result.status, 0, result.error?.message ?? result.stderr)
  const [ready, ...acks] = result.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(ready.type, 'ready')
  assert.deepEqual(acks, modes.map(micWarmMode => ({ type: 'settings_applied', micWarmMode })))
})
