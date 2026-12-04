import type {AdminClient} from './admin.js'
import {AbortError} from './errors.js'

// Versioned resource types: JSON templates, section groups, settings_data sections, settings
// categories, app embeds. Not versioned: locale-file content (already in locales/*.json) and
// ONLINE_STORE_THEME, a legacy aggregate that repeats the granular types.
export type ResourceType =
  | 'ONLINE_STORE_THEME_JSON_TEMPLATE'
  | 'ONLINE_STORE_THEME_SECTION_GROUP'
  | 'ONLINE_STORE_THEME_SETTINGS_DATA_SECTIONS'
  | 'ONLINE_STORE_THEME_SETTINGS_CATEGORY'
  | 'ONLINE_STORE_THEME_APP_EMBED'

const TYPE_BY_GID: Record<string, ResourceType> = {
  OnlineStoreThemeJsonTemplate: 'ONLINE_STORE_THEME_JSON_TEMPLATE',
  OnlineStoreThemeSectionGroup: 'ONLINE_STORE_THEME_SECTION_GROUP',
  OnlineStoreThemeSettingsDataSections: 'ONLINE_STORE_THEME_SETTINGS_DATA_SECTIONS',
  OnlineStoreThemeSettingsCategory: 'ONLINE_STORE_THEME_SETTINGS_CATEGORY',
  OnlineStoreThemeAppEmbed: 'ONLINE_STORE_THEME_APP_EMBED',
}

export interface Theme {
  id: string
  name: string
  role: string
}

export interface Market {
  id: string
  handle: string
}

export interface ShopMeta {
  primaryLocale: string
  locales: string[] // every non-primary locale, published or not
  markets: Market[]
  liveTheme: Theme
}

export interface TranslatableContent {
  key: string
  value: string | null
  digest: string | null
  locale: string
}

export interface Translation {
  key: string
  value: string | null
  locale: string
  outdated: boolean
  /** The market the translation is specific to; null when it applies to every market. */
  market?: {id: string} | null
}

/** A translatable resource; translations are returned under per-locale (and per-market) aliases. */
export interface ResourceNode {
  resourceId: string
  translatableContent: TranslatableContent[]
  [alias: string]: unknown
}

export interface TranslationAlias {
  alias: string
  locale: string
  market: Market | null
}

/** Translation aliases, and the GraphQL selection(s) that fetch them. */
export interface TranslationQuery {
  aliases: TranslationAlias[]
  selections: string[]
}

const ALIASES_PER_QUERY = 50

export const themeNumericId = (gid: string): string => gid.split('/').pop()!

export const themeGid = (themeId: string): string => `gid://shopify/OnlineStoreTheme/${themeId}`

export const typeOf = (resourceId: string): ResourceType | undefined => TYPE_BY_GID[resourceId.split('/')[3]]

/** Re-point a resource GID from one theme to another (the theme ID appears as a path segment or ?theme_id=). */
export const repoint = (resourceId: string, fromId: string, toId: string): string => resourceId.split(fromId).join(toId)

/** gid://shopify/<Type>/<name>?theme_id=… → <name> (e.g. "product.featured", "footer-group") */
export const resourceName = (resourceId: string): string =>
  // Names are form-encoded in GIDs: "Social+media" is "Social media", "customers%2Flogin" is "customers/login".
  decodeURIComponent(resourceId.split('/').slice(4).join('/').split('?')[0].replace(/\+/g, ' '))

/** Resource GID → file under translations/<locale>/, mirroring the theme's own layout. */
export function fileForResource(resourceId: string): string {
  const type = typeOf(resourceId)
  const name = resourceName(resourceId)
  switch (type) {
    case 'ONLINE_STORE_THEME_JSON_TEMPLATE':
      return `templates/${name}.json`
    case 'ONLINE_STORE_THEME_SECTION_GROUP':
      return `sections/${name}.json`
    case 'ONLINE_STORE_THEME_SETTINGS_DATA_SECTIONS':
      return 'config/settings_data.json'
    case 'ONLINE_STORE_THEME_SETTINGS_CATEGORY':
      return 'config/settings_schema.json'
    case 'ONLINE_STORE_THEME_APP_EMBED':
      return 'config/app_embeds.json'
    default:
      throw new AbortError(`No file mapping for resource ${resourceId}`)
  }
}

/** Theme file path (templates/x.json, sections/x.json) → resource GID on a theme. */
function resourceForThemeFile(filename: string, themeId: string): string | null {
  let match: RegExpMatchArray | null
  // Nested names (customers/login) must be URL-encoded in the GID.
  if ((match = filename.match(/^templates\/(.+)\.json$/))) {
    return `gid://shopify/OnlineStoreThemeJsonTemplate/${encodeURIComponent(match[1])}?theme_id=${themeId}`
  }
  if ((match = filename.match(/^sections\/(.+)\.json$/))) {
    return `gid://shopify/OnlineStoreThemeSectionGroup/${encodeURIComponent(match[1])}?theme_id=${themeId}`
  }
  return null
}

export async function getShopMeta(admin: AdminClient): Promise<ShopMeta> {
  const data = await admin.query<{
    shopLocales: {locale: string; primary: boolean; published: boolean}[]
    themes: {nodes: Theme[]}
  }>('{ shopLocales { locale primary published } themes(first: 1, roles: [MAIN]) { nodes { id name role } } }')
  const primary = data.shopLocales.find((l) => l.primary)
  const liveTheme = data.themes.nodes[0]
  if (!primary) throw new AbortError('The store has no primary locale.')
  if (!liveTheme) throw new AbortError('The store has no published theme.')
  return {
    primaryLocale: primary.locale,
    locales: data.shopLocales.filter((l) => !l.primary).map((l) => l.locale),
    markets: await listMarkets(admin),
    liveTheme,
  }
}

/** Every market, all pages: a market adaptation in any of them must be detected. */
async function listMarkets(admin: AdminClient): Promise<Market[]> {
  const markets: Market[] = []
  let after: string | null = null
  do {
    const data: {markets: {nodes: Market[]; pageInfo: {hasNextPage: boolean; endCursor: string}}} = await admin.query(
      'query($after: String) { markets(first: 250, after: $after) { nodes { id handle } pageInfo { hasNextPage endCursor } } }',
      {after},
    )
    markets.push(...data.markets.nodes)
    after = data.markets.pageInfo.hasNextPage ? data.markets.pageInfo.endCursor : null
  } while (after)
  return markets
}

export async function getTheme(admin: AdminClient, themeId: string): Promise<Theme> {
  const data = await admin.query<{theme: Theme | null}>('query($id: ID!) { theme(id: $id) { id name role } }', {id: themeGid(themeId)})
  if (!data.theme) throw new AbortError(`Theme ${themeId} not found.`)
  return data.theme
}

export async function listThemes(admin: AdminClient): Promise<Theme[]> {
  const themes: Theme[] = []
  let after: string | null = null
  do {
    const data: {themes: {nodes: Theme[]; pageInfo: {hasNextPage: boolean; endCursor: string}}} = await admin.query(
      'query($after: String) { themes(first: 250, after: $after) { nodes { id name role } pageInfo { hasNextPage endCursor } } }',
      {after},
    )
    themes.push(...data.themes.nodes)
    after = data.themes.pageInfo.hasNextPage ? data.themes.pageInfo.endCursor : null
  } while (after)
  return themes
}

/**
 * GraphQL selection for a resource with one translations alias per locale, plus one per locale ×
 * market for market adaptations. With `primaryLocale`, the default language's market adaptations
 * are fetched too (the default language has no translation outside a market).
 */
export function translationSelection(locales: string[], markets: Market[] = [], primaryLocale?: string): TranslationQuery {
  // Aliases are numbered, not derived from market handles: "b2b-pros" and "b2b_pros" would collide.
  const aliases: TranslationAlias[] = []
  for (const locale of locales) {
    aliases.push({alias: `t${aliases.length}`, locale, market: null})
    for (const market of markets) aliases.push({alias: `t${aliases.length}`, locale, market})
  }
  if (primaryLocale) for (const market of markets) aliases.push({alias: `t${aliases.length}`, locale: primaryLocale, market})
  const field = (a: TranslationAlias) =>
    `${a.alias}: translations(locale: "${a.locale}"${a.market ? `, marketId: "${a.market.id}"` : ''}) { key value locale outdated market { id } }`
  // Each alias costs ~4 points per batch of 10 resources, and a query may cost at most 1,000.
  // Split the aliases across queries so stores with many markets stay well under that.
  const selections: string[] = []
  for (let i = 0; i === 0 || i < aliases.length; i += ALIASES_PER_QUERY) {
    const chunk = aliases.slice(i, i + ALIASES_PER_QUERY).map(field).join(' ')
    selections.push(i === 0 ? `resourceId translatableContent { key value digest locale } ${chunk}` : `resourceId ${chunk}`)
  }
  return {aliases, selections}
}

/**
 * The translations an alias asked for: its locale, and its market (or none, for the general
 * translation). Filtered on each translation's own locale and market because Shopify doesn't
 * always honor the arguments: when translatableResourcesByIds fetches several resources, every
 * resource after the first gets ALL its translations (every locale, general and market-specific)
 * under each translations field. Taken at face value, one language's text lands in another's
 * file, and general translations look like market adaptations.
 */
export function translationsOf(node: ResourceNode, alias: TranslationAlias): Translation[] {
  const translations = (node[alias.alias] as Translation[] | undefined) ?? []
  const marketId = alias.market?.id ?? null
  return translations.filter((t) => t.locale === alias.locale && (t.market?.id ?? null) === marketId)
}

/** Resources of a type on the published theme (translatableResources only lists the published theme). */
async function listPublishedResourceIds(admin: AdminClient, type: ResourceType): Promise<string[]> {
  const ids: string[] = []
  let after: string | null = null
  do {
    const data: {
      translatableResources: {pageInfo: {hasNextPage: boolean; endCursor: string}; nodes: {resourceId: string}[]}
    } = await admin.query(
      'query($type: TranslatableResourceType!, $after: String) { translatableResources(first: 50, resourceType: $type, after: $after) { pageInfo { hasNextPage endCursor } nodes { resourceId } } }',
      {type, after},
    )
    ids.push(...data.translatableResources.nodes.map((n) => n.resourceId))
    after = data.translatableResources.pageInfo.hasNextPage ? data.translatableResources.pageInfo.endCursor : null
  } while (after)
  return ids
}

/** Every translatable theme resource GID for any theme, published or not. */
export async function themeResourceIds(admin: AdminClient, themeId: string, liveThemeId: string): Promise<string[]> {
  const ids = new Set<string>([`gid://shopify/OnlineStoreThemeSettingsDataSections/${themeId}`])
  // JSON templates and section groups: from the theme's own file list.
  let after: string | null = null
  do {
    const data: {
      theme: {files: {nodes: {filename: string}[]; pageInfo: {hasNextPage: boolean; endCursor: string}}} | null
    } = await admin.query(
      'query($id: ID!, $after: String) { theme(id: $id) { files(first: 250, after: $after, filenames: ["templates/*.json", "templates/customers/*.json", "sections/*.json"]) { nodes { filename } pageInfo { hasNextPage endCursor } } } }',
      {id: themeGid(themeId), after},
    )
    if (!data.theme) throw new AbortError(`Theme ${themeId} not found.`)
    for (const {filename} of data.theme.files.nodes) {
      const id = resourceForThemeFile(filename, themeId)
      if (id) ids.add(id)
    }
    after = data.theme.files.pageInfo.hasNextPage ? data.theme.files.pageInfo.endCursor : null
  } while (after)
  // Settings categories and app embeds carry extra GID params (first_setting_id…): take them
  // from the published theme and re-point them.
  for (const type of ['ONLINE_STORE_THEME_SETTINGS_CATEGORY', 'ONLINE_STORE_THEME_APP_EMBED'] as const) {
    for (const id of await listPublishedResourceIds(admin, type)) ids.add(repoint(id, liveThemeId, themeId))
  }
  return [...ids]
}

/** Fetch resources by GID; GIDs that don't exist on the theme are silently dropped by the API. */
const RESOURCES_PER_QUERY = 10

/** How many queries getResources will run, for progress reporting. */
export const resourceQueryCount = (resourceCount: number, query: TranslationQuery): number =>
  Math.ceil(resourceCount / RESOURCES_PER_QUERY) * query.selections.length

/**
 * Fetch resources by GID with their translations. When the aliases span several selections,
 * each batch is queried once per selection and the results are merged per resource.
 * GIDs that don't exist on the theme are silently dropped by the API.
 */
export async function getResources(
  admin: AdminClient,
  ids: string[],
  query: TranslationQuery,
  onQuery: () => void = () => {},
): Promise<ResourceNode[]> {
  const byId = new Map<string, ResourceNode>()
  for (let i = 0; i < ids.length; i += RESOURCES_PER_QUERY) {
    const batch = ids.slice(i, i + RESOURCES_PER_QUERY)
    for (const selection of query.selections) {
      const data = await admin.query<{translatableResourcesByIds: {nodes: ResourceNode[]}}>(
        `query($ids: [ID!]!) { translatableResourcesByIds(first: ${batch.length}, resourceIds: $ids) { nodes { ${selection} } } }`,
        {ids: batch},
      )
      for (const node of data.translatableResourcesByIds.nodes) {
        const existing = byId.get(node.resourceId)
        if (existing) Object.assign(existing, node)
        else byId.set(node.resourceId, node)
      }
      onQuery()
    }
  }
  return [...byId.values()]
}
