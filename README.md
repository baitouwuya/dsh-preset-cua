# dsh-preset-cua (`@local/dsh-preset-cua`)

A macOS-native **Computer Use Co-Pilot** bundle for **DeepSeek Harness (DSH `0.3.0-rc.3+`)** inspired by high-speed voice-guided desktop agents.

> Dedicated **操控电脑 (Desktop Control)** preset + sidebar panel, resident macOS Cerebellum guarded-plan executor, native Swift vision/input tools, non-activating floating voice & approval widget with hardware AEC, local Apple Silicon MLX **Qwen3-ASR** + pluggable OpenAI-compatible STT, and KV-cache-friendly context management.

---

## Features

### 1. Resident macOS Cerebellum & Guarded Plans (`cua_run_plan`)
- **Single managed resident subprocess** (`bin/cua-cerebellum-macos`, `lib/cerebellum.js`): opens a targeted 30 FPS `ScreenCaptureKit` stream on demand (auto-releasing after 30s idle), with in-memory luminance-grid diffing, Apple Vision OCR, color matching, 90 Hz arc-length-resampled strokes, and real-time external keyboard/mouse intervention braking.
- **Declarative guarded batches** (`cua_run_plan`, `lib/plan-tool.js`): execute 1–64 sequential steps with per-step `before` preconditions (`windowUnchanged`, `frontmost`, `ocr`) and `expect` post-verifiers (`frameChanged`, `settled`, `ocr`, `colorMatch`). Stops on the first failed assertion and returns `failedStep`, `dirtyRect`, `ocr`, and an attached JPEG evidence crop directly to the model.
- **Same-step failure barrier** (`lib/plan-guard.js`): registers `ctx.tools.guard` keyed on `exec.toolStep` (`WeakSet`) so a failed desktop mutation immediately fences any remaining queued desktop mutations in the same LLM step.
- **Strict DSH authorization & safety**: enforces real DSH application consent, `useSystemInput: true` approval, single-job exclusion, Memory Guard pause checks, and zero automatic replay on transport loss.

### 2. Native macOS Swift Acceleration Tools (`lib/helpers-tools.js`)
- **`cua_draw_path`**: 60–120 Hz continuous `CGEvent` drawing with built-in parametric shapes (`heart`, `circle`, `ellipse`, `star`, `rect`, `line`, `arc`, `bezier`), custom polylines, automatic `dashed: true` arc-length splitting, and screenshot-pixel → global-point mapping.
- **`cua_act`**: Ultra-fast native `CGEvent` keyboard/click/scroll/sleep bursts with automatic `op` inference.
- **`cua_ocr`**: Local Apple Silicon Vision OCR returning exact text + `(cx, cy)` pixel centers.
- **`cua_find_color`**: Native ImageIO color swatch locator & scan-line sampler (<30 ms).
- **`cua_wait_settle`**: Native `ScreenCaptureKit` frame-diff settle detector replacing blind sleeps.

### 3. Floating Voice-Assistant & Approval Widget (`native/Voice*.swift`)
- **Non-activating glass capsule**: auto-hides when idle, fades in on push-to-talk (PTT) or active task execution (`right_option` / `option+space` / `f5`), and stays out of the way while operating other apps.
- **Zero-clipping audio capture + hardware AEC** (`native/VoiceCapture.swift`):
  - Enables macOS **`VoiceProcessingIO`** hardware Acoustic Echo Cancellation (isolating channel 0 on multi-channel Apple Silicon VPIO buses) so speaker playback (videos/music) is cancelled before ASR;
  - 1024-frame (~21 ms) audio-thread capture, **400 ms in-memory pre-roll ring buffer**, and **160 ms release tail**;
  - Configurable **`micWarmMode`**: `smart` (active task + 30s cooldown, orange mic dot turns off when idle), `always`, or `off`.
- **Clickable & Voice Approvals (`lib/copilot-approvals.js`, `native/VoiceApprovalCard.swift`)**:
  - Surfaces live DSH `0.3.0-rc.3` authorizations directly on the floating card (`cua-app-access`, `cua-system-input`, and `approval/request` tool/sandbox escalations) using DSH's real Gateway event stream—answering in either the widget or main DSH window immediately syncs and clears the other;
  - Single-click buttons work without stealing focus from the target app (`acceptsFirstMouse`);
  - Optional **voice authorization** (`voiceApproval`) with strict negation precedence (`不要允许` / `don't approve` always deny; questions and unrelated sentences never grant or leak into chat; bound strictly to the card displayed at key-down).

### 4. Local MLX Qwen3-ASR, Pluggable OpenAI STT & Context ASR Correction
- **Local `Qwen3-ASR` via Apple Silicon MLX** (`native/qwen3-asr-worker.py`, `lib/copilot-stt-providers.js`):
  - Resident isolated Python worker (`.venv-asr`, auto-unloads weights after 10 min idle, isolated `cwd` so Memory Guard never bills shared MLX weights to a CUA session);
  - Strong Chinese–English code-switching (`mlx-community/Qwen3-ASR-1.7B-8bit`, `0.6B-bf16`, `0.6B-8bit`, `1.7B-4bit`), with live active-app / window / OCR hotwords passed straight into Qwen3-ASR's native `context` decoder parameter;
  - Registered into DSH's global `ctx.speechToText` registry so both the floating widget and DSH's main chat mic can use it.
- **Pluggable OpenAI-compatible STT (`custom-openai-stt`)**: configure any `/v1/audio/transcriptions` endpoint (`URL` + `Model` + optional `API Key`) in the sidebar (local `mlx-audio` / `whisper.cpp` / `speaches`, or cloud DashScope / Groq / OpenAI / SiliconFlow).
- **Context-aware ASR post-correction (`lib/copilot-asr-correct.js`)**: tracks active apps (with 3-minute TTL decay), window title, screen OCR terms, and recent conversation turns to polish remaining dictation homophones via DSH's native `ctx.llm` (never applied to approval decisions).

### 5. KV-Cache-Friendly Context Management
- **Batched image offload (`lib/image-offload.js`)**: waits until retained screenshots reach a threshold (default `10`), then offloads oldest images in one batch keeping the latest `2`—maximizing prefix KV-cache hit rate.
- **Idle high-water auto-compaction (`lib/context-policy.js`)**: triggers DSH's native `compactNow` when idle above token (`70,000`) or turn (`12`) thresholds.
- **Preset-scoped default model (`lib/model.js`)**: routes fresh `cua` sessions to `deepseek-official/deepseek-flash` (`reasoningEffort: low`) without overriding explicit caller choices.

---

## Requirements

- **macOS on Apple Silicon** (macOS 14+ recommended; Screen Recording, Accessibility, Input Monitoring, and Microphone permissions granted to DeepSeek Harness)
- **DeepSeek Harness (DSH)** `0.3.0-rc.3+`
- **Node.js** `>= 24`
- **Xcode Command Line Tools** (`swiftc`) if rebuilding native binaries
- **Optional (for local Qwen3-ASR)**: [`uv`](https://docs.astral.sh/uv/) + Python 3.12

---

## Installation

### 1. Clone & Build Native Binaries

```bash
git clone https://github.com/baitouwuya/dsh-preset-cua.git
cd dsh-preset-cua
npm run build:native
npm test
```

### 2. Optional: Enable Local MLX `Qwen3-ASR`

Create an isolated `.venv-asr` inside the repo (automatically detected by `qwen3-asr-local` and ignored by git):

```bash
uv venv --python 3.12 .venv-asr
uv pip install --python .venv-asr/bin/python mlx-qwen3-asr
```

The selected MLX weights (default `mlx-community/Qwen3-ASR-1.7B-8bit`) will download automatically on first transcription and stay warm across push-to-talk turns (auto-unloading after 10 minutes of idle time).

### 3. Link into DeepSeek Harness Desktop Profile

```bash
cd ~/.dsh/profiles/desktop
npm link /path/to/dsh-preset-cua
```

Add `@local/dsh-preset-cua` to `~/.dsh/profiles/desktop/package.json` under `dependencies` and `dsh.profile.bundles`:

```json
{
  "dependencies": {
    "@local/dsh-preset-cua": "link:/path/to/dsh-preset-cua"
  },
  "dsh": {
    "profile": {
      "bundles": ["@local/dsh-preset-cua"]
    }
  }
}
```

Keep DSH's `cua-macos` provider configured with `agentPreset: ptc` and `offerSkill: true`, then restart DeepSeek Harness. Open the **操控电脑 (Desktop Control)** item in the left sidebar to configure hotkeys, microphone warm-up, voice approvals, and STT providers.

---

## Tests

```bash
npm test
```

Uses Node's built-in test runner (`node --test test/*.test.js`) with zero external JS runtime or dev dependencies (**91 tests** covering native Swift handshakes, guarded plans, same-step failure barriers, approval gateways, ASR context correction, MLX/OpenAI STT providers, context compaction, and UI panel rendering).

---

## License

[MIT](./LICENSE)
