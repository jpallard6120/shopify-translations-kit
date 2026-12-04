import {Flags} from '@oclif/core'
import {mkdirSync, writeFileSync} from 'node:fs'
import {dirname, join, relative} from 'node:path'
import {TranslationsCommand} from '../../../lib/base-command.js'
import {type Entry, type LocaleFiles, isRedundantAdaptation, normalizeEntry, translationsDir, writeLocale} from '../../../lib/files.js'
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
import {THEME_CHECK_CONFIG, TRANSLATIONS_IGNORE, ensureThemeCheckIgnore} from '../../../lib/theme-check.js'

const OUTDATED_REPORT = 'outdated.md'

export default class Pull extends TranslationsCommand {
  static summary = "Snapshot a theme's content translations into translations/<locale>/."

  static description = `Content translations are the translations of what merchants enter in the theme editor (section and block content in JSON templates, section groups, shared sections, theme settings, app embeds). Shopify stores them per theme, outside the theme files. This saves them as JSON files that mirror the theme layout.

Locale strings (locales/*.json) aren't included; they're already theme files.

Market adaptations (a language adapted for one market in Translate & Adapt) are saved under each entry's "markets", keyed by market handle. Adaptations of the default language go in translations/<default language>/, which exists only when there are some.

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
    if (meta.locales.length === 0 && meta.markets.length === 0) {
      this.abort('The store has no secondary languages or markets; there is nothing to pull.')
    }
    const theme = await this.selectTheme({theme: flags.theme, live: flags.live, liveTheme: meta.liveTheme, header: 'Select a theme to pull translations from'})
    const themeId = themeNumericId(theme.id)
    const languages = meta.locales.length > 0 ? `${meta.primaryLocale} → ${meta.locales.join(', ')}` : meta.primaryLocale
    const markets = meta.markets.length > 0 ? `; markets: ${meta.markets.map((m) => m.handle).join(', ')}` : ''
    this.log(`Pulling from "${theme.name}" (#${themeId}, ${theme.role}); ${languages}${markets}`)

    const query = translationSelection(meta.locales, meta.markets, meta.primaryLocale)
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
    const outdated: Record<string, number> = {}
    const adapted: Record<string, number> = {}
    const outdatedItems: OutdatedItem[] = []

    for (const node of nodes) {
      if (!node.resourceId.includes(themeId)) this.abort(`Unexpected resource from another theme: ${node.resourceId}`)
      const source = new Map(node.translatableContent.map((c) => [c.key, c.value]))
      const file = fileForResource(node.resourceId)
      for (const alias of aliases) {
        const {locale, market} = alias
        for (const t of translationsOf(node, alias)) {
          if (!source.has(t.key)) {
            if (!allSourceKeys.has(t.key)) orphans.add(t.key)
            continue
          }
          const entries = ((files[locale] ??= {})[file] ??= {})
          const entry: Entry = (entries[t.key] ??= {[meta.primaryLocale]: source.get(t.key)})
          if (market) {
            ;(entry.markets ??= {})[market.handle] = t.value
            adapted[locale] = (adapted[locale] ?? 0) + 1
            if (t.outdated) (entry.outdatedMarkets ??= []).push(market.handle)
          } else {
            entry[locale] = t.value
            if (t.outdated) entry.outdated = true
          }
          if (t.outdated) {
            outdated[locale] = (outdated[locale] ?? 0) + 1
            outdatedItems.push({locale, market: market?.handle, resourceId: node.resourceId, file, key: t.key, source: source.get(t.key) ?? null, translation: t.value})
          }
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

    // Adaptations identical to the general text change nothing, and push couldn't register them.
    let redundant = 0
    for (const [locale, localeFiles] of Object.entries(files)) {
      for (const entries of Object.values(localeFiles)) {
        for (const [key, entry] of Object.entries(entries)) {
          for (const [handle, value] of Object.entries(entry.markets ?? {})) {
            if (!isRedundantAdaptation(entry, locale, meta.primaryLocale, value)) continue
            delete entry.markets![handle]
            entry.outdatedMarkets = entry.outdatedMarkets?.filter((h) => h !== handle)
            adapted[locale]--
            redundant++
          }
          // A default-language entry is only there for its adaptations.
          if (locale === meta.primaryLocale && Object.keys(entry.markets ?? {}).length === 0) delete entries[key]
        }
      }
    }
    if (redundant > 0) {
      this.log(`Left out ${redundant} market adaptations identical to the translation they adapt (they change nothing).`)
    }

    // The default-language folder holds market adaptations only; it's written (or removed) like the others.
    for (const locale of [...meta.locales, meta.primaryLocale]) {
      const localeFiles = files[locale] ?? {}
      for (const [file, entries] of Object.entries(localeFiles)) {
        for (const key of Object.keys(entries)) entries[key] = normalizeEntry(entries[key], meta.primaryLocale)
        if (Object.keys(entries).length === 0) delete localeFiles[file]
      }
      const written = writeLocale(root, locale, localeFiles)
      if (locale === meta.primaryLocale && written.length === 0) continue
      for (const path of written) this.log(`  ${path}`)
      const count = Object.values(localeFiles).reduce((sum, entries) => sum + Object.keys(entries).length, 0)
      const details = [`${outdated[locale] ?? 0} outdated`, ...(adapted[locale] ? [`${adapted[locale]} market adaptations`] : [])].join(', ')
      const what = locale === meta.primaryLocale ? 'keys adapted for markets' : 'translations'
      this.log(`${locale}: ${count} ${what} (${details}) in ${written.length} files`)
    }

    // translations/ mirrors the theme layout, so Theme Check would otherwise lint it as theme files.
    const themeCheck = ensureThemeCheckIgnore(root)
    if (themeCheck === 'created') this.log(`Created ${THEME_CHECK_CONFIG} so Theme Check skips translations/.`)
    if (themeCheck === 'updated') this.log(`Added ${TRANSLATIONS_IGNORE} to ${THEME_CHECK_CONFIG}'s ignore list so Theme Check skips translations/.`)
    if (themeCheck === 'manual') {
      this.warn(`Theme Check will lint translations/ as theme files. Add ${TRANSLATIONS_IGNORE} to the ignore list in ${THEME_CHECK_CONFIG}.`)
    }
  }
}
