import {type Theme, resourceName, themeNumericId, typeOf} from './resources.js'

export interface OutdatedItem {
  locale: string
  /** Market handle, for a market adaptation. */
  market?: string
  resourceId: string
  file: string
  key: string
  source: string | null
  translation: string | null
}

/**
 * Link to a resource in Translate & Adapt, e.g.
 * https://admin.shopify.com/store/my-shop/apps/translate-and-adapt/localize/online_store_theme_json_template?themeId=123&shopLocale=en&id=product.featured
 * The path segment is the resource type in lowercase; `id` is the resource's name.
 */
export function translateAndAdaptUrl(storeHandle: string, resourceId: string, themeId: string, locale: string): string {
  const type = (typeOf(resourceId) ?? 'online_store_theme').toLowerCase()
  const params = new URLSearchParams({themeId, shopLocale: locale, id: resourceName(resourceId)})
  return `https://admin.shopify.com/store/${encodeURIComponent(storeHandle)}/apps/translate-and-adapt/localize/${type}?${params}`
}

/** Plain, single-line text for a Markdown table cell. */
function cell(value: string | null, max = 160): string {
  if (value === null) return '_(empty)_'
  const text = value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const clipped = text.length > max ? `${text.slice(0, max - 1)}…` : text
  return clipped.replace(/\|/g, '\\|') || '_(empty)_'
}

export function buildOutdatedReport(options: {
  storeDomain: string
  theme: Theme
  primaryLocale: string
  items: OutdatedItem[]
  generatedAt: Date
}): string {
  const {storeDomain, theme, primaryLocale, items, generatedAt} = options
  const themeId = themeNumericId(theme.id)
  const storeHandle = storeDomain.replace(/\.myshopify\.com$/, '')
  const lines: string[] = [
    '# Outdated content translations',
    '',
    `Store: \`${storeDomain}\` · Theme: "${theme.name}" (#${themeId}, ${theme.role}) · Generated: ${generatedAt.toISOString().slice(0, 10)}`,
    '',
  ]

  if (items.length === 0) {
    lines.push('No outdated translations on this theme.', '')
    return lines.join('\n')
  }

  lines.push(
    `${items.length} translation${items.length === 1 ? ' is' : 's are'} outdated: the source text changed after ${items.length === 1 ? 'it was' : 'they were'} translated.`,
    'Each link opens that template or section group in Translate & Adapt.',
    '',
  )

  const byLocale = new Map<string, OutdatedItem[]>()
  for (const item of items) byLocale.set(item.locale, [...(byLocale.get(item.locale) ?? []), item])

  for (const [locale, localeItems] of [...byLocale].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`## ${locale} (${localeItems.length})`, '')
    const byResource = new Map<string, OutdatedItem[]>()
    for (const item of localeItems) byResource.set(item.resourceId, [...(byResource.get(item.resourceId) ?? []), item])

    const resources = [...byResource].sort(([, a], [, b]) => a[0].file.localeCompare(b[0].file))
    for (const [resourceId, resourceItems] of resources) {
      const url = translateAndAdaptUrl(storeHandle, resourceId, themeId, locale)
      // A Market column only when this table has market adaptations ("all" = the general translation).
      const withMarkets = resourceItems.some((item) => item.market)
      lines.push(
        `### \`${resourceItems[0].file}\` (${resourceItems.length}) · [Open in Translate & Adapt](${url})`,
        '',
        `| Key |${withMarkets ? ' Market |' : ''} Source (${primaryLocale}) | Current translation (${locale}) |`,
        `| --- |${withMarkets ? ' --- |' : ''} --- | --- |`,
      )
      const sorted = resourceItems.sort((a, b) => a.key.localeCompare(b.key) || (a.market ?? '').localeCompare(b.market ?? ''))
      for (const item of sorted) {
        const market = withMarkets ? ` ${item.market ? `\`${item.market}\`` : 'all'} |` : ''
        lines.push(`| \`${item.key}\` |${market} ${cell(item.source)} | ${cell(item.translation)} |`)
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}
