# `@local/dsh-preset-cua`

A zero-dependency DSH bundle that adds a focused Computer Use preset, selects a low-latency default route for eligible new CUA sessions, and appends batched image offload events when retained CUA screenshots reach a threshold.

## What it installs

- **`cua` Agent Preset.** Its custom Chinese and English `name` and `description` are literal roster copy. DSH's localized name keys cover only the shipped preset IDs. The persona encourages one-call discovery, Level 4 background interaction through accessibility IDs, guarded action batching, and assertions at dependent transitions. The complete native `computer-use` skill is added during system-prompt assembly, so the model gets required safety rules without a separate skill-reading tool turn.
- **Guarded foreground input.** `cua_run_plan` uses one resident macOS process. Select the app and observe the window in `cua_run_code`. The live session must first perform an intended operation via DSH with `useSystemInput: true`. The Host revalidates the application handle and PID/window pair before input. A failed plan fences later desktop mutations in the same model step. Inspect the returned observations before continuing.
- **Minimal tools.** The preset composes `ask_user_question`, the native tool registry, and CUA program support. On rc.3 the native root's `allow` filter admits `cua_run_code` and `ask_user_question`. A scoped inherited-tool restriction also hides inherited tools and supports rc.2, where the native root does not filter Agent-local registrations. DSH contributes `cua_run_code` in an Agent-local scope because the provider's `agentPreset` remains `ptc`; do not change that provider setting to `cua`.
- **Preset-specific model default.** New, unseeded, non-child CUA sessions with no recorded/requested selection and no concrete model fields in `agent.options` get `deepseek-official/deepseek-flash`, effort `low`. The plugin checks catalog membership and validates the route/effort with the public `llm` service before appending the public `model/selection` event. It preserves concrete caller options, recorded choices (including one equal to today's host default), and any selection recorded during its asynchronous validation. An unavailable route logs a warning and leaves the host route intact.
- **Batched image offload.** When the current CUA session has at least 10 retained top-level image blocks across visible user/tool-result messages, one `image/offload` event removes the oldest images while keeping the newest 2. Existing projected-off images are excluded from the count and selection. The append runs after publication yields beyond the `session/event` callback. DSH's existing `@deepseek-ai/dsh-compaction-image-offload` projection must be active.

Native PTT supports smart microphone warm-up (active work plus 30 seconds), always warm, and off. Background warm-up requires existing microphone permission. In automatic transcription mode a DeepSeek ASR service failure uses available local SenseVoice and opens a ten-minute cooldown. Explicit provider selections stay pinned.

The bundle uses only DSH's public Cordis services and does not import DSH packages. It never replays desktop input automatically.

## Verified contract limits

- DSH has no preset config field for a default model, so a preset-scoped `agent/created` listener is needed. The hook does not infer whether an explicit choice was made if an external caller wraps its options in getters that hide whether they were provided; the public AgentOptions contract carries values, not their provenance. The shipped Desktop controller uses live getters for global defaults, while ordinary fixed `agentOptions` fields remain detectable. A later UI/MCP `selectModel` operation appends its own selection and takes precedence.
- `tools.restrict({ allow })` applies to inherited registrations; it cannot name the reserved `cua_run_code` program entry. On rc.3, the native root additionally filters Agent-local tools. On rc.2, native root config does not provide that filter, so unrelated tools contributed locally by another plugin could remain visible even though inherited tools are masked. The preset itself does not compose coding, shell, web, git, worktree, or subagent plugins.
- The CUA provider's default `agentPreset: ptc` controls whether it supplies raw `cua` or the persistent `cua_run_code` program entry. Keeping `ptc` is what gives this preset the bound program global. The packaged `computer-use` skill is offered by default in rc.3; set `offerSkill: true` explicitly for rc.2 as well.
- `dsh-compaction-image-offload` supplies the official projection for the `image/offload` event. If that projection is missing, this plugin throws rather than append an event that cannot be projected.

## Configuration

The `cua-preset-model` row accepts `enabled` (default `true`), `provider`, `model`, and `reasoningEffort` (`off`, `low`, or `medium`). `off` is passed as an explicit effort and validated against the selected adapter; it is not treated as omission.

The `cua-preset-image-offload` row accepts `maxRetainedImages` (default `10`) and `keepRecentImages` (default `2`). It counts image blocks, not messages. Only user messages and tool results are considered; assistant output images do not trigger this observer.

## Install

From the desktop profile, link the local package:

```sh
cd ~/.dsh/profiles/desktop
npm link /Users/baitouwuya/dsh-preset-cua
```

Merge this dependency into `package.json` and append the bundle name once to `dsh.profile.bundles`:

```json
{
  "dependencies": {
    "@local/dsh-preset-cua": "link:/Users/baitouwuya/dsh-preset-cua"
  },
  "dsh": {
    "profile": {
      "bundles": ["@local/dsh-preset-cua"]
    }
  }
}
```

Add this to the profile's `cordis.patch.yml`. Preserve any existing entries with these IDs; Cordis patch entries replace their config rather than deep-merge it.

```yaml
- insert:
    - id: cua-preset-tools
      name: '@local/dsh-preset-cua'
    - id: cua-preset-model
      name: '@local/dsh-preset-cua/model'
      config:
        enabled: true
        provider: deepseek-official
        model: deepseek-flash
        reasoningEffort: low
    - id: cua-preset-image-offload
      name: '@local/dsh-preset-cua/image-offload'
      config:
        maxRetainedImages: 10
        keepRecentImages: 2
    - id: preset-cua
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: cua
        name: 桌面操作 · Computer Use
        description: 后台优先，批量操作并验证结果。Background-first desktop automation with verified batches.
        order: 6
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              includeRuntimeContext: false
              prefix: >-
                Use pre-bound cua_run_code for Computer Use. Discover the target app, windows, detailed
                accessibility tree and screenshot in one call. Prefer Level 4 accessibility actions and
                diff verification. Batch deterministic inputs in one call, then verify once. Take screenshots
                only when accessibility is insufficient or visual verification is needed. Avoid repeated
                activation, artificial waits, and per-point sleeps in compact drawing paths.
          - id: cua-rules
            name: '@local/dsh-preset-cua/rules'
          - id: tool-ask-user
            name: '@deepseek-ai/dsh-tool-ask-user'
          - id: tool-registry-native
            name: '@deepseek-ai/dsh-tool-registry-native'
            config:
              allow: [cua_run_code, ask_user_question]
          - id: compaction
            name: cordis:group
            group: true
            isolate:
              compaction: true
            config:
              - id: compaction-basic
                name: '@deepseek-ai/dsh-compaction-basic'
```

The bundle itself defines the three host rows for its inherited-tool mask, model selector, and image observer; the patch above registers these rows along with the preset.

Keep the CUA provider configured with `agentPreset: ptc`. Recommended starting point for the **existing** `cua-macos` provider config is `offerSkill: true`, `dragDurationMs: 160`, and `dragSteps: 16`; add a `screenshotTarget` such as `{ longEdge: 1600, maxBytes: 2097152 }` only when those limits fit your model route. Keep existing provider settings when adding these fields because a Cordis config replacement may otherwise reset them. `allowedApps` is an app-identity grant, not a bundle-ID list; authorize apps through the normal CUA permission flow. `ui-cua` is a separate UI preference row and does not own these provider options.

## Tests

Run `npm test` with Node 24 or later. Tests use Node's built-in test runner and no external runtime or development dependencies.
