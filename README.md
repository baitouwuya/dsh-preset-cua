# `@local/dsh-preset-cua`

A zero-runtime-dependency DSH bundle that adds a compact **Computer Use** Agent Preset, applies a default model route only to new CUA sessions with no explicit model choice, and durably offloads older screenshots in one batch when a CUA Session reaches its image threshold.

## Architecture and verified contracts

- A preset is a root `@deepseek-ai/dsh-agent-preset` declaration with `id`, `name`, `description`, `order`, and a plugin list. Custom preset names and descriptions render directly in the Web preset roster; the built-in locale keys exist only for the shipped IDs.
- The shipped CUA provider defaults to `agentPreset: ptc`: that preset receives native `cua`; other presets receive the provider's persistent `cua_run_code` program entry with `globalThis.cua` initialized by DSH. The new `cua` preset therefore gets the pre-bound program tool without changing the desktop profile's CUA provider row.
- The preset uses positive composition: a short persona, `tool-ask-user`, and this bundle's model hook. It intentionally does not call `tools.restrict({ allow })`. DSH restrictions filter inherited tools and validate allow names at installation; the CUA program is contributed in an Agent-local scope, so it is not an inherited allowlist entry. The minimal preset composition omits coding tools directly and the CUA program remains a local contribution.
- The model hook runs for `agent/created` with `source: startup` inside this preset. It checks the public `modelSelection` projection and request header, resolves model availability through `llm.resolveModelInfo`, rechecks explicit selection after the await, and then uses the public `agent.model.select()` API. Resume, clear, and compaction events do not reapply the default. An unavailable route logs a warning and leaves the current route unchanged.
- Image counting uses `session.surface.nodes`, `sessionQuery.observeSession()` for the event cut, and `session.deriveEventMessage()` for projected message contents. It appends the official `image/offload` payload `{ targets: [{ seq, imageIndexes }] }` after the `session/event` append boundary using a microtask. DSH's existing `dsh-compaction-image-offload` package must be mounted because it registers the `image/offload` message projection; this bundle imports no DSH package.

### Contract limits

- `tools.restrict()` cannot establish an allowlist that names `cua_run_code` as an inherited tool, and it can reject a local tool name as unknown. The preset's minimal positive plugin list is the supported way to keep its visible surface small.
- DSH does not expose a per-preset model-default field. This bundle implements one with a preset-scoped `agent/created` hook and the public model-selection API. A model selection made while the asynchronous availability check is running is rechecked and preserved. A later caller selection is a normal subsequent Session selection and takes precedence.
- `dsh-compaction-image-offload` must already be installed and active. Without its projection provider, the host cannot safely append `image/offload`; this bundle does not duplicate that DSH projection implementation.

## Configuration

The preset model row accepts:

- `enabled` (default `true`)
- `provider` (default `deepseek-official`)
- `model` (default `deepseek-flash`)
- `reasoningEffort`: `off`, `low` (default), or `medium`; `off` omits the field so the adapter default applies.

The host image observer accepts:

- `maxRetainedImages` (default `10`): count at which a batch is offloaded.
- `keepRecentImages` (default `2`): newest occurrences retained after the batch.

A reached threshold emits one append containing all oldest targets except the configured recent images. No event is written below threshold.

## Install

Link the directory as a local DSH package (or use Plugin Manager's local bundle install with this path):

```sh
cd ~/.dsh/profiles/desktop
npm link /Users/baitouwuya/dsh-preset-cua
```

Add `@local/dsh-preset-cua` to `profiles/desktop/package.json` `dsh.profile.bundles`, then add this row to `profiles/desktop/cordis.patch.yml`:

```yaml
- insert:
    - id: cua-preset-image-offload
      name: '@local/dsh-preset-cua/image-offload'
      config:
        maxRetainedImages: 10
        keepRecentImages: 2
    - id: preset-cua
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: cua
        name: Computer Use
        description: Focused desktop automation using background-first CUA and accessibility inspection.
        order: 5
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: Use compact background-first CUA batches and verify once after deterministic actions.
          - id: tool-ask-user
            name: '@deepseek-ai/dsh-tool-ask-user'
          - id: cua-preset-model
            name: '@local/dsh-preset-cua/model'
            config:
              enabled: true
              provider: deepseek-official
              model: deepseek-flash
              reasoningEffort: low
```

The shipped `ui-cua` config can be tuned in the existing profile row. Useful starting values are `dragDurationMs: 160` and `dragSteps: 16`; use `screenshotTarget` to cap screenshot transfer size and `allowedApps` to pre-authorize the exact app identities required by your workflow. These are host-level CUA settings and are intentionally not duplicated in this bundle.

## Tests

```sh
npm test
```
