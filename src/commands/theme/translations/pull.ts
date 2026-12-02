import {Flags} from '@oclif/core'
import {mkdirSync, writeFileSync} from 'node:fs'
import {dirname, join, relative} from 'node:path'
import {TranslationsCommand} from '../../../lib/base-command.js'
import {type Entry, type LocaleFiles, translationsDir, writeLocale} from '../../../lib/files.js'
import {type OutdatedItem, buildOutdatedReport} from '../../../lib/outdated-report.js'
import {
  fileForResource,
  getResources,
  getShopMeta,
  resourceQueryCount,
  themeNumericId,
  themeResourceIds,
  translationSelection,
  translationsOf,
} from '../../../lib/resources.js'

const OUTDATED_REPORT = 'outdated.md'

export default class Pull extends TranslationsCommand {
  static summary = "Snapshot a theme's content translations into translations/<locale>/."

  static description = `Content translations are the translations of what merchants enter in the theme editor (section and block content in JSON templates, section groups, shared sections, theme settings, app embeds). Shopify stores them per theme, outside the theme files. This saves them as JSON files that mirror the theme layout.

Locale strings (locales/*.json) aren't included; they're already theme files.

Each translations/<locale>/ folder is rewritten entirely, so translations removed in the admin show up as deletions in git. Read-only on the store.`

  static examples = [
    '<%= config.bin %> <%= command.id %> --store my-shop',
    '<%= config.bin %> <%= command.id %> --store my-shop --live',
    '<%= config.bin %> <%= command.id %> --store my-shop --theme 123456789 --path ./my-theme',
    '<%= config.bin %> <%= command.id %> --store my-shop --live --outdated',
  ]

  static flags = {
    theme: Flags.string({
      char: 't',
      description: 'Theme ID to pull from. Without --theme or --live, you pick from a list of the store’s themes.',
      env: 'SHOPIFY_FLAG_THEME_ID',
      exclusive: ['live'],
    }),
    live: Flags.boolean({
      char: 'l',
      description: 'Pull from the live (published) theme.',
      env: 'SHOPIFY_FLAG_LIVE',
      default: false,
    }),
    outdated: Flags.boolean({
      description: `Instead of updating translations/<locale>/, write a report of the theme's outdated translations (with Translate & Adapt links) to translations/${OUTDATED_REPORT}.`,
      default: false,
    }),
  }

  async run(): Promise<void> {
    const flags = await this.parseWithEnvironment(Pull)
    const root = this.resolvePath(flags.path)
    const admin = this.createAdmin(flags.store, flags['api-version'])

    const meta = await getShopMeta(admin)
    const liveId = themeNumericId(meta.liveTheme.id)
    if (meta.locales.length === 0) this.abort('The store has no secondary languages; there is nothing to pull.')
    const theme = await this.selectTheme({theme: flags.theme, live: flags.live, liveTheme: meta.liveTheme, header: 'Select a theme to pull translations from'})
    const themeId = themeNumericId(theme.id)
    this.log(`Pulling from "${theme.name}" (#${themeId}, ${theme.role}); ${meta.primaryLocale} → ${meta.locales.join(', ')}`)

    const query = translationSelection(meta.locales, meta.markets)
    const {aliases} = query
    const ids = await themeResourceIds(admin, themeId, liveId)
    const nodes = await this.withProgress('Fetching translations', resourceQueryCount(ids.length, query), (tick) =>
      getResources(admin, ids, query, tick),
    )

    // A resource's translations can include keys owned by a sibling resource (e.g. "product" also
    // returns "section.product.classic.json…" keys), so only the resource whose content has the key writes it.
    const allSourceKeys = new Set(nodes.flatMap((n) => n.translatableContent.map((c) => c.key)))
    const files: Record<string, LocaleFiles> = {}
    const orphans = new Set<string>()
    const marketSpecific: string[] = []
    const outdated: Record<string, number> = {}
    const outdatedItems: OutdatedItem[] = []

    for (const node of nodes) {
      if (!node.resourceId.includes(themeId)) this.abort(`Unexpected resource from another theme: ${node.resourceId}`)
      const source = new Map(node.translatableContent.map((c) => [c.key, c.value]))
      const file = fileForResource(node.resourceId)
      for (const {alias, market} of aliases) {
        for (const t of translationsOf(node, alias)) {
          if (market) {
            marketSpecific.push(`${market.handle} ${t.locale} ${t.key}`)
            continue
          }
          if (!source.has(t.key)) {
            if (!allSourceKeys.has(t.key)) orphans.add(t.key)
            continue
          }
          const entry: Entry = {[meta.primaryLocale]: source.get(t.key), [t.locale]: t.value}
          if (t.outdated) {
            entry.outdated = true
            outdated[t.locale] = (outdated[t.locale] ?? 0) + 1
            outdatedItems.push({locale: t.locale, resourceId: node.resourceId, file, key: t.key, source: source.get(t.key) ?? null, translation: t.value})
          }
          ;((files[t.locale] ??= {})[file] ??= {})[t.key] = entry
        }
      }
    }

    if (flags.outdated) {
      const {shop} = await admin.query<{shop: {myshopifyDomain: string}}>('{ shop { myshopifyDomain } }')
      const report = buildOutdatedReport({
        storeDomain: shop.myshopifyDomain,
        theme,
        primaryLocale: meta.primaryLocale,
        items: outdatedItems,
        generatedAt: new Date(),
      })
      const path = join(translationsDir(root), OUTDATED_REPORT)
      mkdirSync(dirname(path), {recursive: true})
      writeFileSync(path, report)
      this.log(`${outdatedItems.length} outdated translations → ${relative(process.cwd(), path) || path}`)
      this.log('translations/<locale>/ was left unchanged.')
      return
    }

    if (orphans.size > 0) {
      this.warn(`${orphans.size} translations point at content that no longer exists on the theme (not saved):\n${[...orphans].join('\n')}`)
    }
    if (marketSpecific.length > 0) {
      // The file format has no place for market overrides yet; refuse rather than drop them silently.
      this.abort(
        `Found ${marketSpecific.length} market-specific translations, which this format doesn't store yet. Nothing was written.\n${marketSpecific.slice(0, 20).join('\n')}`,
      )
    }

    for (const locale of meta.locales) {
      const localeFiles = files[locale] ?? {}
      const written = writeLocale(root, locale, localeFiles)
      for (const path of written) this.log(`  ${path}`)
      const count = Object.values(localeFiles).reduce((sum, entries) => sum + Object.keys(entries).length, 0)
      this.log(`${locale}: ${count} translations (${outdated[locale] ?? 0} outdated) in ${written.length} files`)
    }
  }
}
