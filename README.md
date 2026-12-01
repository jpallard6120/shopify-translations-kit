# shopify-translations-kit

A Shopify CLI plugin that keeps theme translations in version control and copies them between themes.

```sh
shopify theme translations pull --store my-shop                    # pick a theme → translations/
shopify theme translations push --store my-shop                    # pick a theme, dry run
shopify theme translations push --store my-shop --theme 123 --apply
```

## Why

Shopify stores translations of **section and block content, section groups and theme settings**
per theme ID, outside the theme files. Duplicating a theme in the admin copies them, but a theme
created any other way starts with none: **Connect from GitHub**, `shopify theme push --unpublished`,
a theme upload. When it's published, every translated section falls back to the default language.

Locale files (`locales/*.json`) aren't affected; they're theme files and travel with the code.

This plugin saves those per-theme translations under `translations/` in your theme repo, keyed so
they apply to **any** theme with the same content.

## Install

Requires a Shopify CLI with `shopify store execute` (tested on 5.1.0) and Node 22+.

```sh
git clone <this repo> && cd shopify-translations-kit
npm install && npm run build
shopify plugins link .
```

Authenticate the store once (the plugin reuses this session; it never handles tokens itself):

```sh
shopify store auth --store my-shop.myshopify.com \
  --scopes read_translations,write_translations,read_themes,read_locales,read_markets
```

## Commands

Run from your theme folder, or pass `--path`. Flags mirror the core theme commands, including
their env vars: `--store` (`SHOPIFY_FLAG_STORE`), `--theme` (`SHOPIFY_FLAG_THEME_ID`), `--live`
(`SHOPIFY_FLAG_LIVE`), `--allow-live` (`SHOPIFY_FLAG_ALLOW_LIVE`), `--path` (`SHOPIFY_FLAG_PATH`),
`--environment` (`SHOPIFY_FLAG_ENVIRONMENT`).

**`shopify.theme.toml` environments** work like core: `-e <name>` applies that environment's keys
(`store`, `theme`, `live`, `path`…) to flags you didn't pass explicitly; without `-e`, an environment
named `default` is used if present. Keys the plugin doesn't have (`live-reload`, `ignore`…) are
ignored. The file is searched from `--path` upward.

**Store fallback:** with no `--store` and none from an environment, the plugin uses the store core
theme commands remember from your last `shopify theme … --store` (read-only).

**Choosing a theme:** `--theme <id>`, or `--live` for the published theme. With neither, you pick
from the store's themes in the CLI's own searchable list (grouped by role, like `shopify theme pull`).
Without a terminal (CI, pipes), one of the flags is required.

### `shopify theme translations pull [--theme <id> | --live]`

Snapshots a theme's translations into `translations/<locale>/`. Read-only on the store. Each locale
folder is rewritten entirely, so translations removed in the admin show up as deletions in `git diff`.

### `shopify theme translations push [--theme <id> | --live] [--apply] [--skip-outdated] [--allow-live]`

Registers the repo's translations on a theme. **Dry run unless `--apply`.** Writing to the live
theme asks for confirmation after showing the plan (or requires `--allow-live` without a terminal).
An entry is written
only when the target theme has the same key **and** the same source text. Everything else is
reported, and nothing on the target is ever deleted:

| Status | Meaning |
| --- | --- |
| `toWrite` | Will be written (or was, with `--apply`) |
| `upToDate` | The target already has this translation |
| `skippedOutdated` | Flagged outdated and `--skip-outdated` was passed |
| `missingKey` | The template/section/block doesn't exist on the target |
| `sourceChanged` | The source text differs on the target; the translation needs review |

## File format

`translations/<locale>/` mirrors the theme layout:

| File | Shopify resource |
| --- | --- |
| `templates/<name>.json` | JSON template |
| `sections/<group>.json` | Section group (header, footer, overlay…) |
| `config/settings_data.json` | Shared static sections |
| `config/settings_schema.json` | Theme settings (social links…) |
| `config/app_embeds.json` | App embeds |

Each file maps Shopify's translation key to the source text, the translation and, when Shopify
flags it, `outdated` (the source changed after it was translated):

```json
{
  "section.index.json.16630230569c7e0b92.title:1wwxhrwnu9cm9": {
    "fr": "Inscrivez-vous à notre infolettre!",
    "en": "Sign up to our newsletter",
    "outdated": true
  }
}
```

Keys come from Shopify; don't invent them. A renamed template, section or block gets new keys.
Files contain no theme ID, so the same files apply to any theme.

## Typical flows

- **After edits in Translate & Adapt:** `pull`, review the diff, commit.
- **New theme from a GitHub branch:** make sure its content matches (same section/block IDs and
  source text), then `push --theme <newId>`, then `--apply`, then check the preview in each
  language before publishing.
- **Branch per theme:** translations live next to the content they translate, on the same branch.
  A seasonal theme on its own branch carries its own `translations/`.

## Limits

- Market-specific translations aren't stored; `pull` stops (writes nothing) if it finds any.
- Pushing a translation flagged `outdated` makes the target treat it as current; the flag stays
  in the repo.
- Theme settings categories and app embeds are located through the published theme, so they're
  found on another theme only if they also exist on the published one.

## How the plugin works (Shopify CLI internals)

Shopify doesn't document CLI plugins. What this plugin relies on, from reading CLI 5.1.0:

- **The CLI is a bundled oclif app** (`@oclif/core` 4.8.3 with `@oclif/plugin-plugins`). A plugin is
  a normal oclif package; `shopify plugins link|install` loads it. The only filter is a
  deny-list of plugins already built in (`@shopify/app`, `@shopify/plugin-cloudflare`).
- **Commands can join core topics:** `dist/commands/theme/translations/pull.js` becomes
  `shopify theme translations pull` and shows in `shopify theme --help`.
- **Admin API access** goes through the host's own `store:execute` command, loaded with
  `config.findCommand('store:execute').load()` and run in-process. Running the class directly
  (not `config.runCommand`) avoids firing the CLI's analytics hooks once per internal query.
- **`store execute` calls `process.exit` on failure** (via oclif's error handling). The plugin
  intercepts `process.exit` and buffers output during each call, then turns the JSON error it
  printed into a readable message.
- **Errors:** the CLI's handler duck-types its fatal errors by an own `type` property
  (`0` Abort, `1` AbortSilent, `2` Bug). Anything else, including oclif `CLIError`s from a plugin's
  own copy of `@oclif/core`, is treated as a CLI bug: printed with a stack trace and reported to
  Shopify's Bugsnag. The plugin converts every failure to an `AbortError` (`type: 0`).
- **Prompts:** the CLI's UI components (`renderAutocompletePrompt`, `renderConfirmationPrompt`…)
  live in a bundle chunk (currently `dist/ui-<hash>.js`), exported under their public names. Nothing
  is hardcoded: the plugin tries chunks named `ui-*.js` first, then scans every chunk in `dist/` for
  one exporting both `renderAutocompletePrompt` and `renderConfirmationPrompt` (~70 ms), and
  verifies the exports after importing. Core theme commands build their picker with
  `renderAutocompletePrompt({message, choices: [{label, value, group}]})`. If no chunk qualifies,
  the plugin falls back to requiring `--theme` / `--live`.
- **Environments and the remembered store** aren't available to plugins: they're implemented in
  cli-kit's base `Command` (`resultWithEnvironment`) and the theme command base, which a plugin
  doesn't extend. The plugin reimplements the same rules (explicit flags and `SHOPIFY_FLAG_*` win;
  `default` environment when no `-e`; boolean keys can only be `true`) and reads the remembered
  store from the CLI's `shopify-cli-theme-conf` settings (`themeStore`). It never writes there.
- **Telemetry:** the CLI's prerun/postrun hooks run for plugin commands too, so Shopify's usage
  analytics see the command name, like any core command.
- When linked for development, the CLI warns that the plugin "is a linked ESM module and cannot be
  auto-transpiled"; it runs the compiled `dist/`. Rebuild after changes (`npm run dev` watches).
