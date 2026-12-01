import {Flags} from '@oclif/core'
import {TranslationsCommand} from '../../../lib/base-command.js'
import {type RepoEntry, readLocale, repoLocales} from '../../../lib/files.js'
import {
  getResources,
  getShopMeta,
  resourceQueryCount,
  themeNumericId,
  themeResourceIds,
  translationSelection,
  translationsOf,
} from '../../../lib/resources.js'

interface TargetKey {
  resourceId: string
  value: string | null
  digest: string | null
  existing: Record<string, {value: string | null; outdated: boolean}>
}

type Planned = RepoEntry & {target: TargetKey}

export default class Push extends TranslationsCommand {
  static summary = 'Register the content translations in translations/<locale>/ on a theme.'

  static description = `Dry run unless --apply. An entry is written only when the target theme has the same key AND the same source text; everything else is reported (missingKey: the section/block/template doesn't exist there; sourceChanged: the source text differs, so the translation needs review). Never deletes translations on the target.

Typical use: after creating a theme from a GitHub branch (which starts without content translations), push the repo's content translations to it before publishing. Locale strings (locales/*.json) aren't affected.`

  static examples = [
    '<%= config.bin %> <%= command.id %> --store my-shop',
    '<%= config.bin %> <%= command.id %> --store my-shop --theme 123456789',
    '<%= config.bin %> <%= command.id %> --store my-shop --theme 123456789 --apply',
  ]

  static flags = {
    theme: Flags.string({
      char: 't',
      description: 'Theme ID to write translations to. Without --theme or --live, you pick from a list of the store’s themes.',
      env: 'SHOPIFY_FLAG_THEME_ID',
      exclusive: ['live'],
    }),
    live: Flags.boolean({
      char: 'l',
      description: 'Write to the live (published) theme.',
      env: 'SHOPIFY_FLAG_LIVE',
      default: false,
    }),
    'allow-live': Flags.boolean({
      char: 'a',
      description: 'Allow writing to the live theme without a confirmation prompt (required when not interactive).',
      env: 'SHOPIFY_FLAG_ALLOW_LIVE',
      default: false,
    }),
    apply: Flags.boolean({
      description: 'Write the translations. Without it, only reports what would be written.',
      default: false,
    }),
    'skip-outdated': Flags.boolean({
      description: 'Leave out entries flagged "outdated" (the source changed after they were translated).',
      default: false,
    }),
  }

  async run(): Promise<void> {
    const flags = await this.parseWithEnvironment(Push)
    const root = this.resolvePath(flags.path)
    const admin = this.createAdmin(flags.store, flags['api-version'])

    const meta = await getShopMeta(admin)
    const liveId = themeNumericId(meta.liveTheme.id)
    const target = await this.selectTheme({theme: flags.theme, live: flags.live, liveTheme: meta.liveTheme, header: 'Select a theme to push translations to'})
    const targetId = themeNumericId(target.id)
    this.log(`${flags.apply ? 'APPLY' : 'DRY RUN'} → "${target.name}" (#${targetId}, ${target.role})`)

    const locales: string[] = []
    const repo: RepoEntry[] = []
    for (const locale of repoLocales(root)) {
      if (!meta.locales.includes(locale)) {
        this.warn(`Skipping translations/${locale}: not a secondary language on this store.`)
        continue
      }
      locales.push(locale)
      repo.push(...readLocale(root, locale))
    }
    if (repo.length === 0) this.abort(`No translations found under ${root}/translations. Run \`shopify theme translations pull\` first.`)

    const query = translationSelection(locales)
    const {aliases} = query
    const ids = await themeResourceIds(admin, targetId, liveId)
    const nodes = await this.withProgress('Fetching target translations', resourceQueryCount(ids.length, query), (tick) =>
      getResources(admin, ids, query, tick),
    )
    const index = new Map<string, TargetKey>()
    for (const node of nodes) {
      for (const c of node.translatableContent) {
        index.set(c.key, {resourceId: node.resourceId, value: c.value, digest: c.digest, existing: {}})
      }
      for (const {alias, locale} of aliases) {
        for (const t of translationsOf(node, alias)) {
          const key = index.get(t.key)
          if (key) key.existing[locale] = {value: t.value, outdated: t.outdated}
        }
      }
    }

    const toWrite: Planned[] = []
    const upToDate: RepoEntry[] = []
    const skippedOutdated: RepoEntry[] = []
    const missingKey: RepoEntry[] = []
    const sourceChanged: Planned[] = []
    for (const item of repo) {
      const t = index.get(item.key)
      if (!t) missingKey.push(item)
      else if (t.value !== item.entry[meta.primaryLocale]) sourceChanged.push({...item, target: t})
      else if (t.existing[item.locale]?.value === item.entry[item.locale]) upToDate.push(item)
      else if (flags['skip-outdated'] && item.entry.outdated) skippedOutdated.push(item)
      else toWrite.push({...item, target: t})
    }

    this.log(
      `toWrite: ${toWrite.length}, upToDate: ${upToDate.length}, skippedOutdated: ${skippedOutdated.length}, missingKey: ${missingKey.length}, sourceChanged: ${sourceChanged.length}`,
    )
    const clip = (s: unknown) => JSON.stringify(s).slice(0, 120)
    for (const i of missingKey) this.log(`MISSING KEY     ${i.locale}/${i.file}  ${i.key}`)
    for (const i of sourceChanged) {
      this.log(`SOURCE CHANGED  ${i.locale}/${i.file}  ${i.key}\n    repo:   ${clip(i.entry[meta.primaryLocale])}\n    target: ${clip(i.target.value)}`)
    }
    const outdatedWrites = toWrite.filter((i) => i.entry.outdated).length
    if (outdatedWrites > 0) {
      this.log(`note: ${outdatedWrites} of the writes are flagged outdated in the repo; the target will treat them as current.`)
    }

    if (!flags.apply) {
      this.log('Dry run: nothing written. Re-run with --apply to register the translations above.')
      return
    }
    if (toWrite.length === 0) {
      this.log('Nothing to write.')
      return
    }
    await this.confirmLiveWrite(target, flags['allow-live'])

    type TranslationInput = {locale: string; key: string; value: string; translatableContentDigest: string}
    const byResource = new Map<string, TranslationInput[]>()
    for (const i of toWrite) {
      const list = byResource.get(i.target.resourceId) ?? []
      list.push({
        locale: i.locale,
        key: i.key,
        value: String(i.entry[i.locale] ?? ''),
        translatableContentDigest: i.target.digest ?? '',
      })
      byResource.set(i.target.resourceId, list)
    }

    const chunks: {resourceId: string; translations: TranslationInput[]}[] = []
    for (const [resourceId, translations] of byResource) {
      for (let i = 0; i < translations.length; i += 50) chunks.push({resourceId, translations: translations.slice(i, i + 50)})
    }

    let written = 0
    const errors: string[] = []
    await this.withProgress('Writing translations', chunks.length, async (tick) => {
      for (const {resourceId, translations} of chunks) {
        try {
          const data = await admin.mutate<{
            translationsRegister: {userErrors: {field: string[] | null; message: string; code: string}[]; translations: {key: string}[] | null}
          }>(
            'mutation($resourceId: ID!, $translations: [TranslationInput!]!) { translationsRegister(resourceId: $resourceId, translations: $translations) { userErrors { field message code } translations { key locale } } }',
            {resourceId, translations},
          )
          written += data.translationsRegister.translations?.length ?? 0
          for (const e of data.translationsRegister.userErrors) errors.push(`${resourceId}: ${e.code} ${e.message} (${e.field?.join('.') ?? ''})`)
        } catch (error) {
          errors.push(`${resourceId}: ${error instanceof Error ? error.message : String(error)}`)
        }
        tick()
      }
    })

    this.log(`written: ${written}/${toWrite.length}`)
    if (errors.length > 0) this.abort(`${errors.length} errors:\n${errors.join('\n')}`)
  }
}
