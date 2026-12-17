/**
 * Lightweight pre-built orchestration helpers for `cua_run_code`.
 * Import once per session (cached in persistent Node runtime):
 *   const kit = await import('/Users/baitouwuya/dsh-preset-cua/lib/kit.js')
 */

/** Poll until a matching window appears (replaces blind setTimeout waits). */
export async function waitWindow(app, predicate = w => w.isOnScreen !== false, { timeoutMs = 4000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs
  let last = []
  while (Date.now() <= deadline) {
    last = await app.getWindows()
    const hit = last.find(predicate)
    if (hit) return { windowInfo: hit, windows: last }
    await new Promise(r => setTimeout(r, intervalMs))
  }
  return { windowInfo: undefined, windows: last }
}

/** One-call app launch + primary window selection + AX tree + optional screenshot. */
export async function open(cua, selector, {
  screenshot = true,
  axDetails = true,
  maxElements = 300,
  windowPredicate = w => w.isOnScreen !== false && (w.bounds?.width ?? 0) > 120 && (w.bounds?.height ?? 0) > 80,
  timeoutMs = 5000,
} = {}) {
  const app = await cua.getApp(selector)
  const { windowInfo, windows } = await waitWindow(app, windowPredicate, { timeoutMs })
  const picked = windowInfo ?? windows[0]
  if (!picked) return { app, windows, win: undefined, tree: '', shot: undefined }
  const win = await app.getWindow(picked.windowId)
  const tree = await win.getAccessibilityTree({ details: axDetails, maxElements })
  const shot = screenshot ? await win.getScreenshot() : undefined
  return { app, windows, windowInfo: picked, win, tree, shot }
}

/** Sequential Level-4 invoke batch with optional post-batch AX diff. */
export async function batchInvoke(win, ids, { diff = true, details = true, maxElements = 300 } = {}) {
  const results = []
  for (const id of ids) {
    results.push({ id, result: await win.invoke(String(id)) })
  }
  const treeDiff = diff ? await win.getAccessibilityTree({ details, showDiff: true, maxElements }) : undefined
  return { results, treeDiff }
}

/** Independent background clicks with optional AX diff. For dependent foreground steps use the cua_run_plan tool. */
export async function batchClick(win, targets, { diff = true, details = true, maxElements = 300, useSystemInput } = {}) {
  const results = []
  const opts = useSystemInput === undefined ? undefined : { useSystemInput }
  for (const target of targets) {
    results.push({ target, result: opts ? await win.click(target, opts) : await win.click(target) })
  }
  const treeDiff = diff ? await win.getAccessibilityTree({ details, showDiff: true, maxElements }) : undefined
  return { results, treeDiff }
}

/** Filter accessibility tree lines by regex and extract element IDs. */
export function findAx(treeText, pattern) {
  const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern), 'i')
  const matches = []
  for (const line of String(treeText ?? '').split('\n')) {
    if (!re.test(line)) continue
    const m = line.match(/\[(\d+)\]/)
    matches.push({ id: m ? m[1] : undefined, line: line.trim() })
  }
  return matches
}
