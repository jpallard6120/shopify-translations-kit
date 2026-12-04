# Translations Kit

A [Shopify CLI](https://shopify.dev/docs/api/shopify-cli) plugin that keeps your theme's **content
translations** in version control and copies them to any theme, so publishing a new theme doesn't
wipe them.

```sh
shopify theme translations pull     # pick a theme → translations/ in your repo
shopify theme translations push     # pick a theme → see what would be written
shopify theme translations push --theme 123456789 --apply
```

## Two kinds of theme translations

Shopify calls both of these "theme translations", but they're different things, stored in different
places. This README calls them **locale strings** and **content translations**.

| | **Locale strings** | **Content translations** |
| --- | --- | --- |
| What | The theme's own interface text: "Add to cart", "Sold out", form labels… | Translations of what merchants type into the theme editor: headings, rich text, buttons, header and footer, theme settings, app embeds |
| Written by | The theme developer, in code | The merchant, in the theme editor |
| Stored in | `locales/*.json`, in the theme files | Shopify's database, **attached to one theme ID** |
| Identified by | Translation keys (`products.product.add_to_cart`), read with the `t` filter | Keys Shopify generates from the template, section, block and setting (`section.index.json.<section>.<setting>:…`) |
| In the Admin API | `ONLINE_STORE_THEME_LOCALE_CONTENT` | `ONLINE_STORE_THEME_JSON_TEMPLATE`, `_SECTION_GROUP`, `_SETTINGS_DATA_SECTIONS`, `_SETTINGS_CATEGORY`, `_APP_EMBED` |
| Moves with your code | ✅ Yes, they're theme files | ❌ **No**: see below |

**This plugin manages content translations.** Locale strings already live in your repo and need
nothing extra.

## The problem: content translations are tied to a theme

Content translations are what you edit in **Translate & Adapt**, or import as CSV. They belong to
one specific theme. Duplicating a theme in the admin copies them, but every other way of creating
a theme starts with none:

- **Add theme → Connect from GitHub** (the GitHub integration always creates a new theme)
- `shopify theme push --unpublished`, or pushing to a theme created by the CLI
- uploading a theme ZIP

Nothing warns you. The new theme previews fine in the default language. Then you publish it, and
every translated section on the storefront falls back to the default language. Locale strings
still work, which makes it easy to miss: the buttons are translated, but the content around them
isn't. The content translations are still there, attached to the old, now unpublished theme.

This makes Git-based workflows painful for multilingual stores: one theme per branch, blue/green
deploys, or moving a store to a repo you control.

### Shopify's position

This has been reported repeatedly on the Shopify CLI repo and closed each time, because the fix
belongs to other teams (Translate & Adapt, the GitHub integration):

- [Shopify/cli#1562](https://github.com/Shopify/cli/issues/1562) (March 2023), *`theme push -u`
  breaks translations from Translate & Adapt*. Closed by Shopify:
  > "we expected Translate & Adapt translations to be connected to the store, although they are connected to a theme."
  >
  > "`theme push` ≠ duplicate, so it can not and should not be responsible for copy-pasting translations"
- [Shopify/cli#3165](https://github.com/Shopify/cli/issues/3165) (December 2023), *theme translations
  lost when pushing theme with Shopify GitHub integration*. Closed and locked in September 2024:
  > "this issue was closed as won't do because this team can't actually fix this issue"
  >
  > "the CLI and the github integration are not the same tooling and are not owned by the same teams."
- [Shopify/cli#4486](https://github.com/Shopify/cli/issues/4486) (September 2024), *theme
  translations are lost when pulling / pushing between different themes*. Closed in March 2025:
  > "that app has the limitation that it gets attached to the theme instance, so the new theme wouldn't really get the translations from the published one."
  >
  > "I'm closing this issue, as it can't be fixed at the CLI level."

The workaround the community settled on is in
[this Shopify Community thread](https://community.shopify.com/t/why-did-my-theme-update-erase-most-translations/192860?page=2):
export a CSV per language, find-and-replace the old theme ID with the new one, and re-import. It's
manual, per language, easy to get wrong, and leaves nothing in version control.

## How this plugin fixes it

Content translations are attached to a theme ID, but their **keys aren't**. Shopify builds each key
from the template, section ID, block ID and setting (for example `section.index.json.slideshow_x.title:…`).
Two themes with the same content have the same keys and the same source text.

So the plugin:

1. **Pulls** a theme's content translations into plain JSON files in your theme repo
   (`translations/<locale>/`, next to `locales/`), mirroring the theme's own layout, **with no theme
   ID in them**.
2. **Versions** them with Git, next to the templates they translate. Changes made in Translate &
   Adapt show up as a normal diff.
3. **Pushes** them onto any theme through the Admin API. Each translation is written only where the
   target has the **same key and the same source text**, so nothing ends up on the wrong field.
   Everything else is reported, and nothing is ever deleted.

The usual flow when publishing a theme built from a branch:

```sh
shopify theme translations pull --live                   # snapshot what's live, commit it
# connect the branch / push the new theme as usual, then:
shopify theme translations push --theme <new-theme-id>   # dry run: check what will be written
shopify theme translations push --theme <new-theme-id> --apply
# preview the new theme in each language, then publish
```

It runs inside the Shopify CLI as `shopify theme translations …`, reuses your existing CLI login, and
reads `shopify.theme.toml` like the core theme commands.

## Install

Requirements: Node 22+ and a Shopify CLI that has `shopify store execute` (tested on 5.1.0).

```sh
git clone https://github.com/jpallard6120/shopify-translations-kit.git
cd shopify-translations-kit
npm install && npm run build
shopify plugins link .
```

Each store needs a one-time login. The plugin reuses this session through the CLI and never
handles tokens itself. In a terminal, the first `pull` or `push` on a store that has no session
offers to log in for you (it opens your browser). In CI or a non-interactive shell, run the
login yourself beforehand:

```sh
shopify store auth --store my-shop.myshopify.com \
  --scopes read_translations,write_translations,read_themes,read_locales,read_markets
```

To remove it: `shopify plugins unlink shopify-translations-kit`.

## Usage

Run the commands from your theme folder, or pass `--path`. In an interactive terminal, the long
steps (fetching and writing translations) show a progress bar. It's hidden in CI and when output
is piped.

### `shopify theme translations pull [--theme <id> | --live]`

Snapshots a theme's content translations into `translations/<locale>/`. Read-only on the store. Each
locale folder is rewritten entirely, so translations removed in the admin show up as deletions in
`git diff`.

#### `--outdated`: list outdated translations

A translation is outdated when its source text changed after it was translated.
`pull --outdated` writes a report of the theme's outdated translations to `translations/outdated.md`
**instead of** updating `translations/<locale>/`, so it's safe to run against any theme.

The report is Markdown, grouped by language and file. Each file links straight to that template or
section group in Translate & Adapt, followed by a table of the key, the source text and the current
translation. When a file has outdated market adaptations, the table gets a Market column (`all` for
the translation outside markets):

```markdown
### `templates/index.json` (2) · [Open in Translate & Adapt](https://admin.shopify.com/store/my-shop/apps/translate-and-adapt/localize/online_store_theme_json_template?themeId=123456789&shopLocale=en&id=index)

| Key | Source (fr) | Current translation (en) |
| --- | --- | --- |
| `section.index.json.newsletter_aB3dE9.title:1x2y3z4w5v6u` | Abonnez-vous à l’infolettre | Subscribe to our newsletter |
```

The links are built from the store, theme, language and resource, so they work for any store. Links
to theme settings and shared sections use the same pattern, but Translate & Adapt may not open them
directly.

The report reflects what Shopify flags on that theme. After a `push`, the target theme no longer
flags anything (see [Limits](#limits)), so run it against the theme you pushed *from*.

### `shopify theme translations push [--theme <id> | --live] [--apply] [--skip-outdated] [--allow-live]`

Registers the repo's content translations on a theme. **Dry run unless `--apply`.** Writing to the
live theme asks for confirmation after showing the plan (or requires `--allow-live` without a
terminal).

An entry is written only when the target theme has the same key **and** the same source text.
Everything else is reported, and nothing on the target is ever deleted:

| Status | Meaning |
| --- | --- |
| `toWrite` | Will be written (or was, with `--apply`) |
| `upToDate` | The target already has this translation |
| `skippedOutdated` | Flagged outdated and `--skip-outdated` was passed |
| `missingKey` | The template/section/block doesn't exist on the target |
| `sourceChanged` | The source text differs on the target; the translation needs review |
| `unknownMarket` | A market adaptation for a market handle the store doesn't have; skipped |
| `redundant` | A market adaptation identical to the translation it adapts; skipped (Shopify refuses it) |

The counts are per value written: an entry with a translation and a Canada adaptation counts twice.

### Choosing the store and theme

Flags mirror the core theme commands, env vars included:

| Flag | Env var | |
| --- | --- | --- |
| `-s, --store` | `SHOPIFY_FLAG_STORE` | `my-shop` or `my-shop.myshopify.com` |
| `-t, --theme` | `SHOPIFY_FLAG_THEME_ID` | Theme ID |
| `-l, --live` | `SHOPIFY_FLAG_LIVE` | Use the published theme |
| `-e, --environment` | `SHOPIFY_FLAG_ENVIRONMENT` | Environment from `shopify.theme.toml` |
| `--path` | `SHOPIFY_FLAG_PATH` | Theme folder (default: current folder) |
| `-a, --allow-live` | `SHOPIFY_FLAG_ALLOW_LIVE` | `push` only: write to the live theme without a prompt |

- **Theme:** `--theme <id>`, or `--live` for the published theme. With neither, you pick from the
  store's themes in the CLI's own searchable list, grouped by role, as in `shopify theme pull`.
  Without a terminal (CI, pipes), one of the flags is required.
- **`shopify.theme.toml` environments** work like in core: `-e <name>` applies that environment's
  keys (`store`, `theme`, `live`, `path`…) to flags you didn't pass explicitly. Without `-e`, an
  environment named `default` is used if there is one. Keys the plugin doesn't use (`live-reload`,
  `ignore`…) are ignored. The file is searched from `--path` upward.
- **Store fallback:** with no `--store` and none from an environment, the plugin uses the store
  that core theme commands remember from your last `shopify theme … --store`. It only reads that
  value.

## File format

Content translations go in `translations/<locale>/`, which mirrors the theme layout. Locale strings
stay in `locales/`, untouched:

```
my-theme/
├── locales/              ← locale strings (theme files, unchanged)
│   ├── en.default.json
│   └── fr.json
├── templates/
├── sections/
└── translations/         ← content translations (managed by this plugin)
    ├── en/               ← one folder per secondary language
    │   ├── templates/index.json
    │   ├── sections/header-group.json
    │   └── config/settings_data.json
    └── fr/               ← the default language: market adaptations only, if any
        └── templates/index.json
```

| File | Shopify resource |
| --- | --- |
| `templates/<name>.json` | JSON template |
| `sections/<group>.json` | Section group (header, footer, overlay…) |
| `config/settings_data.json` | Shared static sections |
| `config/settings_schema.json` | Theme settings (social links…) |
| `config/app_embeds.json` | App embeds |

**Theme Check:** because `translations/` mirrors the theme layout, Theme Check (the editor
extension and `shopify theme check`) mistakes its files for theme files. For example, it reports
`translations/<locale>/config/settings_schema.json` as invalid theme settings ("Incorrect type.
Expected "array""). To exclude the folder, add a `.theme-check.yml` at the theme root. A file with
only `ignore` keeps the default checks:

```yaml
ignore:
  - /translations/**
```

Each file maps Shopify's key to the source text, the translation and, when Shopify flags it,
`outdated` (the source text changed after it was translated):

```json
{
  "section.index.json.newsletter_aB3dE9.title:1x2y3z4w5v6u": {
    "fr": "Abonnez-vous à l’infolettre",
    "en": "Subscribe to our newsletter",
    "outdated": true
  }
}
```

- Keys come from Shopify; don't invent them. Renaming a template, section or block gives it new keys.
- Files contain no theme ID, so the same files apply to any theme.
- `outdated` entries are kept so you can find them (`grep -rl '"outdated"' translations/`) and
  review them. For a report with Translate & Adapt links, use `pull --outdated`.

### Market adaptations

In Translate & Adapt, you can adapt a language for one market: for example, "Colour" for the UK
market and "Color" everywhere else. An entry keeps its folder language's adaptations in `markets`,
keyed by market handle, and lists the outdated ones in `outdatedMarkets`:

`translations/en/templates/product.json`

```json
{
  "section.product.json.main.title:abc123": {
    "fr": "Couleur",
    "en": "Color",
    "markets": { "ca": "Colour", "uk": "Colour" },
    "outdatedMarkets": ["ca"]
  }
}
```

The default language can be adapted too ("Couleur" for France, "Coloris" for Belgium). Those
adaptations go in the default language's own folder, which only exists when there are some. Its
entries have the same shape, without a separate translation:

`translations/fr/templates/product.json`

```json
{
  "section.product.json.main.title:abc123": {
    "fr": "Couleur",
    "markets": { "be": "Coloris" }
  }
}
```

- **Every value has one home.** An English adaptation lives in `en/`, a French one in `fr/`, so a
  language's folder is the only place to change it.
- **An adaptation doesn't need a translation.** If only the UK market is adapted, the entry has
  `markets` but no `en`, and `push` writes only the UK adaptation.
- **Only real adaptations are kept.** Shopify can hold an adaptation that's identical to the
  translation it adapts (or, in the default language's folder, to the source text). It changes
  nothing, and Shopify refuses to register one ("Value cannot match original content"). So `pull`
  leaves these out, and `push` skips any it finds (`redundant`).
- **Markets are matched by handle.** `push` registers `markets.uk` on the store's market with the
  handle `uk`. On a store without that market, it's reported and skipped.

### Several languages

Each secondary language gets its own folder, like `locales/` has one file per language. An entry
holds the default-language source text and **that folder's language only**. With French as the
default language, translated into English and Spanish:

`translations/en/templates/index.json`

```json
{
  "section.index.json.newsletter_aB3dE9.title:1x2y3z4w5v6u": {
    "fr": "Abonnez-vous à l’infolettre",
    "en": "Subscribe to our newsletter",
    "outdated": true
  }
}
```

`translations/es/templates/index.json`

```json
{
  "section.index.json.newsletter_aB3dE9.title:1x2y3z4w5v6u": {
    "fr": "Abonnez-vous à l’infolettre",
    "es": "Suscríbete a nuestro boletín"
  }
}
```

- **The source text is repeated in each language's file.** `push` uses it to check, language by
  language, that the target theme still has the same source text.
- **`outdated` is per language,** as in Shopify. Above, the English translation is outdated and
  the Spanish one isn't.
- **A file only exists where there are translations.** A section translated into English but not
  Spanish appears under `en/` only.
- **Diffs follow languages.** A Spanish fix only touches `es/`. A change to the source text shows
  up in every language that translates that field.

## Typical workflows

- **After the merchant edits content translations in Translate & Adapt:** `pull`, review the diff,
  commit. Do it alongside your usual "pull the live theme's JSON" routine.
- **Publishing a theme created from a branch:** first make sure its content matches (same section and
  block IDs, same source text). Then `push --theme <id>`, check the dry run, `--apply`, and preview
  each language before publishing.
- **One branch per theme:** content translations live next to the content they translate, on the
  same branch. A seasonal theme on its own branch carries its own `translations/`.

## Limits

- **Outdated flags don't survive a push.** Shopify's API only accepts a translation for the *current*
  source text, so `push` registers outdated translations as current on the target theme. A later
  `pull` from that theme then drops their `"outdated": true` (and `outdatedMarkets`) from the repo. To keep the list, review
  outdated translations before pushing (`pull --outdated`), or recover the flags from Git history
  (or from a `pull` of the original theme).
- **Theme settings categories and app embeds** are located through the published theme. On another
  theme, they're found only if the published theme has them too.
- **Unofficial:** this relies on undocumented Shopify CLI behaviour (see below). A CLI update could
  require a plugin update.

## Planned

### Default-language text for untranslated content

Today, `pull` only writes entries that already have a translation. Content that was never
translated doesn't appear in `translations/`, so the repo can't show what's missing.

Planned: `pull` also writes every translatable text field in the default language, with the
translation set to `null` until someone fills it in:

```json
{
  "section.index.json.hero_Xy12Ab.heading:7k3m9p2q1r0s": {
    "fr": "Nouvelle collection",
    "en": null
  }
}
```

This makes untranslated content easy to find (`grep -rn '": null' translations/`), and lets you
translate new sections directly in the repo and `push` them, without opening Translate & Adapt.
Entries left at `null` are skipped by `push`.

## Development

```sh
npm run dev      # recompile on save (tsc --watch)
npm run build    # one-off build
```

The CLI runs the compiled `dist/`, so rebuild after changes. There's no need to relink: `shopify
plugins link` only records the folder path, and commands are discovered from `dist/commands/` on
each run. Relink only if you move the folder or rename the package. While linked, the CLI prints
a harmless warning that the plugin "is a linked ESM module and cannot be auto-transpiled".

## How it works (Shopify CLI internals)

Shopify doesn't document CLI plugins. This is what the plugin relies on, from reading CLI 5.1.0:

- **The CLI is a bundled oclif app** (`@oclif/core` 4.8.3 with `@oclif/plugin-plugins`). A plugin is
  a normal oclif package that `shopify plugins link|install` loads. The only filter is a deny-list
  of plugins that are already built in (`@shopify/app`, `@shopify/plugin-cloudflare`).
- **Commands can join core topics:** `dist/commands/theme/translations/pull.js` becomes
  `shopify theme translations pull` and shows in `shopify theme --help`.
- **Admin API access** goes through the CLI's own `store:execute` command, loaded with
  `config.findCommand('store:execute').load()` and run in-process. Running the class directly,
  rather than through `config.runCommand`, avoids firing the CLI's analytics hooks once per query.
- **`store execute` calls `process.exit` on failure**, through oclif's error handling. The plugin
  intercepts `process.exit` and buffers output during each call, then turns the JSON error it
  printed into a readable message.
- **Errors:** the CLI's handler recognizes its own fatal errors by duck typing, on an own `type`
  property (`0` Abort, `1` AbortSilent, `2` Bug). Anything else is treated as a CLI bug: printed with a
  stack trace and reported to Shopify's Bugsnag. That includes oclif `CLIError`s from a plugin's own
  copy of `@oclif/core`. The plugin turns every failure into an `AbortError` (`type: 0`).
- **Prompts:** the CLI's UI components (`renderAutocompletePrompt`, `renderConfirmationPrompt`…) live
  in a bundle chunk (currently `dist/ui-<hash>.js`), exported under their public names. Nothing is
  hardcoded. The plugin tries chunks named `ui-*.js` first, then scans every chunk in `dist/` for one
  exporting both prompts (about 70 ms), and checks the exports after importing. If no chunk
  qualifies, it falls back to requiring `--theme` or `--live`.
- **Environments and the remembered store** aren't available to plugins. They're implemented in
  cli-kit's base `Command` and the theme command base, which a plugin doesn't extend. The plugin
  reimplements the same rules and reads the remembered store from the CLI's `shopify-cli-theme-conf`
  settings (`themeStore`). It never writes there.
- **Telemetry:** the CLI's prerun and postrun hooks also run for plugin commands, so Shopify's usage
  analytics see the command name, as for any core command.

### Stores with many languages and markets

Translations are fetched with one query field per language, plus one per language × market, the
default language included (for market adaptations). `push` only asks for the markets the repo
adapts. Each field costs about 4 points per batch of 10 resources, and a single
Admin API query may cost at most 1,000. So:

- Markets are fetched in pages of 250, so none are missed.
- **Each result is checked against its own language and market.** When a query fetches several
  resources, Shopify ignores the `locale` and `marketId` arguments for every resource after the
  first: each translations field returns all of that resource's translations, in every language,
  general and market-specific. The plugin asks for each translation's locale and market, and only
  keeps those that match the field. Otherwise one language's text would land in another's file,
  and general translations would look like market adaptations.
- Translation fields are split across several queries, 50 per query (about 210 points each), and the
  results are merged per resource.
- The client reads Shopify's rate-limit bucket after each query, and waits for it to refill before
  it runs low, instead of failing with `THROTTLED`. Throttled or network failures are retried up
  to 5 times.

## License

[MIT](LICENSE)
