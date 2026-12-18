# Desktop Control · 操控电脑

`@local/dsh-preset-cua` is a macOS Computer Use preset for DeepSeek Harness (DSH) **0.3.0-rc.3+**. It adds the `cua` preset, a control panel, a resident guarded-plan executor and five native Swift tools. It runs independently of [Voice Enhance](https://github.com/baitouwuya/dsh-voice-enhance).

## Install

Use macOS on Apple Silicon, Node.js 24+ and Xcode Command Line Tools for `swiftc`. Grant the DSH desktop host Screen Recording, Accessibility and Input Monitoring permissions as needed. Enable DSH Computer Use with `cua-macos`, `agentPreset: ptc` and `offerSkill: true`.

```sh
git clone https://github.com/baitouwuya/dsh-preset-cua.git
cd dsh-preset-cua
npm run build:native
npm test
```

Merge these entries into `~/.dsh/profiles/desktop/package.json`, replacing the example path with the absolute checkout path. Keep existing dependencies and bundles.

```json
{
  "dependencies": { "@local/dsh-preset-cua": "link:/path/to/dsh-preset-cua" },
  "dsh": { "profile": { "bundles": ["@local/dsh-preset-cua"] } }
}
```

Run `pnpm install` in the profile directory to resolve the link, then restart DSH. The bundle supplies `cordis.patch.yml` automatically. If upgrading from the combined plugin, replace the old `cua-copilot-settings` override with **only** the six settings below and move the other settings to the companion's separate row.

## Use

Open **操控电脑 / Desktop Control** in the sidebar. Start or reopen a control session, or choose **New session** to create a fresh one. Selecting another preset does not retarget this panel. **Stop now** interrupts the pinned control turn and cancels its guarded plan. Check tokens, retained screenshots, completed turns, compactions and cache hit rate in **Session context**. **Compact now** requires an idle, unpaused session with an empty inbox.

Save changes in the panel, or override the settings in the profile's `cordis.patch.yml`:

```yaml
- id: cua-copilot-settings
  name: "@local/dsh-preset-cua/copilot-settings"
  config:
    enabled: true
    defaultEffort: low
    maxRetainedImages: 10
    keepRecentImages: 2
    compactTokenThreshold: 70000
    maxTurnsSinceCompact: 12
```

`defaultEffort` accepts `low` or `off`. Keep fewer recent images than the batch threshold. The turn threshold must be at least two.

## How it works

### 1. Resident macOS Cerebellum & Guarded Plans (`cua_run_plan`)
- **Single managed resident subprocess** (`bin/cua-cerebellum-macos`, `lib/cerebellum.js`): opens a targeted 30 FPS `ScreenCaptureKit` stream on demand (auto-releasing after 30s idle), with in-memory luminance-grid diffing, Apple Vision OCR, color matching, 90 Hz arc-length-resampled strokes, and real-time external keyboard/mouse intervention braking.
- **Declarative guarded batches** (`cua_run_plan`, `lib/plan-tool.js`): execute 1–64 sequential steps with per-step `before` preconditions (`windowUnchanged`, `frontmost`, `ocr`) and `expect` post-verifiers (`frameChanged`, `settled`, `ocr`, `colorMatch`). Stops on the first failed assertion and returns `failedStep`, `dirtyRect`, `ocr`, and an attached JPEG evidence crop directly to the model.
- **Same-step failure barrier** (`lib/plan-guard.js`): registers `ctx.tools.guard` keyed on `exec.toolStep` (`WeakSet`) so a failed desktop mutation immediately fences any remaining queued desktop mutations in the same LLM step.
- **Strict DSH authorization & safety**: enforces real DSH application consent, `useSystemInput: true` approval, single-job exclusion, Memory Guard pause checks, and zero automatic replay on transport loss.

### 2. Native macOS Swift Acceleration Tools (`lib/helpers-tools.js`)
- **`cua_draw_path`**: 60–120 Hz continuous `CGEvent` drawing with built-in parametric shapes (`heart`, `circle`, `ellipse`, `star`, `rect`, `line`, `arc`, `bezier`), custom polylines, automatic `dashed: true` arc-length splitting, and screenshot-pixel → global-point mapping.
- **`cua_act`**: Ultra-fast native `CGEvent` keyboard/click/scroll/sleep bursts with automatic `op` inference.
- **`cua_ocr`**: Local Apple Silicon Vision OCR returning exact text + `(cx, cy)` pixel centers.
- **`cua_find_color`**: Native ImageIO color swatch locator & scan-line sampler.
- **`cua_wait_settle`**: Native `ScreenCaptureKit` frame-diff settle detector replacing blind sleeps.

### 3. KV-Cache-Friendly Context Management
- **Batched image offload (`lib/image-offload.js`)**: waits until retained screenshots reach a threshold (default `10`), then offloads oldest images in one batch keeping the latest `2`—maximizing prefix KV-cache hit rate.
- **Idle high-water auto-compaction (`lib/context-policy.js`)**: triggers DSH's native `compactNow` when idle above token (`70,000`) or turn (`12`) thresholds.
- **Preset-scoped default model (`lib/model.js`)**: routes fresh `cua` sessions to `deepseek-official/deepseek-flash` (`reasoningEffort: low`) without overriding explicit caller choices.

The local owner-only `/cua-copilot` endpoint exposes status via GET and accepts JSON actions `start`, `pin`, `stop`, `compact` and `settings`. Other installed plugins can stop a plan through `ctx.get('cuaPlans').stop(agent)` without changing the preset.

## Tests and license

`npm test` runs the Node test suite, including a real macOS cerebellum handshake, without sending desktop input. The six binaries in `bin/` can be rebuilt with `npm run build:native`. No third-party JavaScript dependencies are required.

[MIT](./LICENSE)
