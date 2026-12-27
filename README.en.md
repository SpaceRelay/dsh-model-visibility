# dsh-model-visibility

**English · [中文](README.md)**

Model visibility for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): control which models appear in the conversation model selector.

> This repository is the [SpaceRelay](https://github.com/SpaceRelay)-maintained fork. Starting with `0.3.0` it targets DeepSeek Harness 0.3 and reads the catalog through `remote.models.catalog()`. For DSH 0.2.x, use the upstream 0.2.x release.

Installs a dedicated **Model visibility** settings section (right after 模型 / Models in the left nav):

- 🔍 **Search** — live filter by model name / id / provider
- 🎚️ **Per-model switches** — hide a model and it disappears from the selector instantly; flip back to restore
- 📦 **Provider-level batch** — hide or show every model of one provider in one click
- ♻️ **Reset all** — clear the hidden list
- 🛡️ **Zero intrusion** — writes only the plugin's own hidden list, never your provider config; hiding a model a session already uses never interrupts that session
- 🆕 **New models visible by default** — the plugin remembers what to hide, not what to show

## Preview

![Model visibility section](https://raw.githubusercontent.com/SpaceRelay/dsh-model-visibility/main/docs/screenshot.png)

## Requirements

- **DeepSeek Harness 0.3.x** (this fork is developed and verified against `0.3.0-rc.5`; for DSH 0.2.x use the upstream 0.2.x release)
- Node.js 22+

## Install

Install this fork's DSH 0.3 build directly from git:

```sh
dsh plugin --profile web add github:SpaceRelay/dsh-model-visibility
```

Restart `dsh web` to activate.

## How it works

- **Host half** (`lib/index.js`): declares the `hidden` field `.volatile()`, so a settings-form write commits the new value into the same stable reference through the Loader (no plugin restart), and wraps `ctx.llm.listModels` at its source — both the conversation selector and the settings page receive the filtered catalog. Catalog membership is advisory in the harness, so hiding a model a session already uses never breaks that session's dispatch.
- **Browser half** (`lib/client.js`): registers a `settings.section` page; durable state rides the shared `ctx.configForms` form. The catalog arrives through DSH 0.3's `ctx.remote.models.catalog()` and refreshes on five invalidation channels: `llm/adapters-updated`, `llm/models-updated`, `settings/document-updated`, `credentials/record-updated` and `credentials/reference-updated`. The settings echo from the plugin's own hidden-list writes is ignored to avoid a redundant fetch. Page state is the union of the filtered catalog and the hidden entries, each hidden entry labeled by the display-name snapshot captured when it was hidden.

## Development and tests

```sh
pnpm install --ignore-scripts
pnpm test
pnpm run typecheck
```

`pnpm test` builds first, then runs the browser-half regression tests (`test/client.test.mjs`, which load the real `lib/client.js` with in-memory host doubles) and the Host smoke test (`scripts/smoke-host.mjs`, covering volatile updates on Cordis 4.2 and catalog filtering). The tests need no network or API key; the client tests read the built `lib/client.js` directly.

## Uninstall

```sh
dsh plugin --profile web remove dsh-model-visibility
```

Uninstalling restores everything: the plugin never writes provider config, and the hidden list dies with the package.

## License

MIT
