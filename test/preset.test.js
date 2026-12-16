import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8')

test('patch registers localized custom preset metadata and scoped model/offload plugins', () => {
  assert.match(patch, /id: preset-cua[\s\S]*?name: '@deepseek-ai\/dsh-agent-preset'/)
  assert.match(patch, /id: cua[\s\S]*?name: Computer Use[\s\S]*?description: Focused desktop automation/)
  assert.match(patch, /name: '@local\/dsh-preset-cua\/model'/)
  assert.match(patch, /name: '@local\/dsh-preset-cua\/image-offload'/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-ask-user'/)
})

test('preset uses positive minimal composition and relies on CUA program scope for cua_run_code', () => {
  const preset = patch.split('id: preset-cua')[1]
  assert.match(preset, /id: persona/)
  assert.match(preset, /id: tool-ask-user/)
  assert.doesNotMatch(preset, /tool-(?:bash|fs|git|worktree|subagent)|tools\.restrict|tool-web/)
  assert.match(patch, /maxRetainedImages: 10/)
  assert.match(patch, /keepRecentImages: 2/)
})
