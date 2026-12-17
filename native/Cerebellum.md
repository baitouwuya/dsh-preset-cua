# Cerebellum IPC (Milestone 1)

`bin/cua-cerebellum-macos` reads and writes one UTF-8 JSON object per line. Stdout is protocol only.
One process owns one watch and one active job. There is no action queue. Only the Host should supply
the target: **check the live session, application consent and system-input policy before calling this
bridge**. A watch validates OS identity, not DSH consent. Share one bridge across CUA sessions and
serialize ownership in the Host. Never automatically retry a failed or disconnected action.

```js
import { createCerebellum } from '@local/dsh-preset-cua/cerebellum'
const engine = createCerebellum(ctx) // inject subprocess; dispose with owner
await engine.ready
const { generation, width, height } = await engine.request('watch', { windowId, pid })
const target = { windowId, generation }
const pending = engine.request('run_plan', {
  ...target, timeoutMs: 3000, saveJPEG: true,
  steps: [{
    before: { frontmost: true, windowUnchanged: true },
    action: { op: 'clickOcr', ocr: { text: 'Colors', accurate: true } },
    expect: { kind: 'ocr', text: 'Blue', timeoutMs: 500 },
  }],
}, { signal })
// From the Stop handler: await engine.cancel(pending.id)
try { await pending } finally { await engine.release(windowId) }
// On Host disposal: await engine.dispose()
```

## Wire contract

- Startup event: `{type:"ready",pid:number}`. Requests: `{id:string,cmd:string,...fields}`.
  Success: `{id,ok:true,...result}`. Failure: `{id,ok:false,code,reason,...diagnostics}`.
- `request()` returns a promise with `.id` immediately. Failures reject with `error.code` and the
  native reply in `error.details`. `TRANSPORT_LOST` means effects are unknown; this handle is dead.
  The bridge waits for `ready` and generates IDs. `timeoutMs` is a whole-job limit (1–120000, default 30000).
- `owner {windowId}` → `{pid}` reads only window ownership metadata for a Host-selected window, before capture or input. The Host must still authorize the binding.
- `ping` → `{pong:true}`. `watch {windowId,pid}` (positive integers) → `{generation,windowId,pid,width,height,bounds}`.
  `generation` is opaque. `bounds` are global screen points; **all command coordinates are pixels
  of this watch, origin top left**, not model-resized screenshot pixels. `region` = `{x,y,width,height}` (integer).
- `ocr {windowId,generation,region?,accurate?}` → `{items,count}`; up to 256 `{text,confidence,bounds,cx,cy}`.
  `accurate` defaults false. `find_color {windowId,generation,region?,rgb:[r,g,b],tolerance?}` →
  `{matched,x,y,rgb,distance,matchCount}` (sRGB bytes, Euclidean tolerance default 20; x/y are the nearest pixel).
- `wait_settle {windowId,generation,region?,quietMs?,timeoutMs?}` → `{settled,changed,dirtyRect?,elapsedMs}`.
  Default quiet 120 ms, verification timeout 4000 ms. Stability alone is not action success.
- `run_plan {windowId,generation,steps,timeoutMs?,saveJPEG?}` → `{completed,elapsedMs}`.
  `act {windowId,generation,action}` and `draw_path {windowId,generation,action}` execute one action
  without semantic post-verification; `draw_path` requires `op:"dragPath"`.
- `cancel {requestId}` → `{cancelled:boolean}`. The acknowledgement is separate from the interrupted
  request's **terminal** reply. `release {windowId}` cancels matching work and drops capture.
  `quit` acknowledges then exits. EOF and SIGTERM initiate cleanup. The bridge escalates quit to
  managed termination after 500 ms. A hard kill cannot guarantee release of OS input.
- A new watch, 30 seconds idle, release, or execution/capture failure invalidates the binding.
  `BUSY` and `WRONG_TARGET` do not transfer ownership. Do not start a new operation until settlement.

## Plans

1–64 steps: `{action,before?,expect?}`. Window identity, geometry, foreground, modal, external input
and focus checks are mandatory for all plans. `before` accepts `{windowUnchanged?:true,frontmost?:true,ocr?:query}`.
`query` = `{text,region?,accurate?}`. Preconditions and expectations use case-insensitive substring search;
`clickOcr` requires one exact case-insensitive match with confidence ≥0.6. A recheck rejects changed text pixels.

| `action.op` | Other fields |
|---|---|
| `click` | `x,y` (single left click) |
| `clickOcr` | `ocr:query` |
| `key` | `key`, optional `modifiers` array (`cmd`, `ctrl`, `option`, `shift`), `repeatCount` 1–100, `intervalMs` 5–2000 (default 30). Key names in `ActionRunner.swift`. |
| `scroll` | `x,y,dx?,dy?` in lines, ±100, nonzero vector |
| `dragPath` | `points:[[x,y],...]` (2–4096) **or** `shape:{kind:"circle"\|"heart",cx,cy,radius}`; `durationMs` 20–10000 (default 380). Expand other shapes via `generateShapePoints` on the Host. |
| `sleep` | `ms` 0–5000 |

`expect` = `{kind,region?,timeoutMs?,...}`. Timeout 1–15000 ms, default 1500.
`frameChanged` checks net luma-grid change ≥0.2%; `settled` accepts `quietMs` ≥20 and less than timeout;
`ocr` takes `text,accurate?`; `colorMatch` takes `rgb,tolerance?`; `none` or omission skips semantic checks.
Choose an explicit semantic assertion for every dependent transition. There is no rollback.

Plan failures can include `failedStep` (zero-based), `elapsedMs`, `dirtyRect`, `ocr` (up to ten cached hits),
`jpegPath` or `evidenceError`. On an eligible verification failure `saveJPEG:true` writes a private temporary
JPEG (region, dirty bounds or full frame; longest edge ≤960). Host must remove it after attachment admission.
Cancellation and target loss never start new OCR or JPEG work.
