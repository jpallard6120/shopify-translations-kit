import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {dirname, join, relative} from 'node:path'
import {AbortError} from './errors.js'

/**
 * One key as stored in translations/<locale>/: the default-language source text, the folder
 * language's translation (absent in the default-language folder, and when only markets are
 * adapted), Shopify's outdated flag, and market adaptations of the folder's language by handle.
 */
export interface Entry {
  [locale: string]: string | null | boolean | undefined | Record<string, string | null> | string[]
  outdated?: boolean
  markets?: Record<string, string | null>
  outdatedMarkets?: string[]
}

/** Entry fields that aren't locale codes. */
const META_FIELDS = new Set(['outdated', 'markets', 'outdatedMarkets'])

/** An entry's text for a locale (source or translation); undefined when it has none. */
export function entryText(entry: Entry, locale: string): string | null | undefined {
  const value = entry[locale]
  return typeof value === 'string' || value === null ? value : undefined
}

/**
 * The text a market sees when it has no adaptation: the folder language's translation, or the
 * source text in the default language's folder. Undefined when the entry has no translation.
 */
export function generalText(entry: Entry, locale: string, primaryLocale: string): string | null | undefined {
  return entryText(entry, locale === primaryLocale ? primaryLocale : locale)
}

/**
 * An adaptation identical to the general text changes nothing for that market, and Shopify refuses
 * to register one ("Value cannot match original content").
 */
export function isRedundantAdaptation(entry: Entry, locale: string, primaryLocale: string, value: string | null): boolean {
  const general = generalText(entry, locale, primaryLocale)
  return general !== undefined && value === general
}

/**
 * Fixed field order so diffs stay stable: source, translation, outdated, then markets and
 * outdatedMarkets sorted by handle.
 */
export function normalizeEntry(entry: Entry, primaryLocale: string): Entry {
  const out: Entry = {}
  out[primaryLocale] = entry[primaryLocale]
  for (const [field, value] of Object.entries(entry)) if (field !== primaryLocale && !META_FIELDS.has(field)) out[field] = value
  if (entry.outdated) out.outdated = true
  if (entry.markets && Object.keys(entry.markets).length > 0) {
    out.markets = Object.fromEntries(Object.keys(entry.markets).sort().map((h) => [h, entry.markets![h]]))
  }
  if (entry.outdatedMarkets && entry.outdatedMarkets.length > 0) out.outdatedMarkets = [...new Set(entry.outdatedMarkets)].sort()
  return out
}

/** file (relative to translations/<locale>/) → key → entry */
export type LocaleFiles = Record<string, Record<string, Entry>>

export interface RepoEntry {
  locale: string
  file: string
  key: string
  entry: Entry
}

export const translationsDir = (root: string): string => join(root, 'translations')

/** Top-level keys sorted so diffs stay stable; entry fields keep their insertion order. */
export function sortedJson(obj: Record<string, unknown>): string {
  const sorted = Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]))
  return JSON.stringify(sorted, null, 2) + '\n'
}

/** Replace translations/<locale>/ entirely, so translations removed in the admin show as deletions. */
export function writeLocale(root: string, locale: string, files: LocaleFiles): string[] {
  const dir = join(translationsDir(root), locale)
  rmSync(dir, {recursive: true, force: true})
  const written: string[] = []
  for (const [file, entries] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const path = join(dir, file)
    mkdirSync(dirname(path), {recursive: true})
    writeFileSync(path, sortedJson(entries))
    written.push(relative(root, path))
  }
  return written
}

/** Locale folders present under translations/. */
export function repoLocales(root: string): string[] {
  const dir = translationsDir(root)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => statSync(join(dir, name)).isDirectory())
}

export function readLocale(root: string, locale: string): RepoEntry[] {
  const dir = join(translationsDir(root), locale)
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((name) => {
      const path = join(d, name)
      if (statSync(path).isDirectory()) return walk(path)
      return path.endsWith('.json') ? [path] : []
    })
  const entries: RepoEntry[] = []
  for (const path of walk(dir)) {
    const file = relative(dir, path)
    let parsed: Record<string, Entry>
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      throw new AbortError(`Invalid JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
    for (const [key, entry] of Object.entries(parsed)) {
      const problem = entryProblem(entry)
      if (problem) throw new AbortError(`Invalid entry "${key}" in ${path}: ${problem}`)
      entries.push({locale, file, key, entry})
    }
  }
  return entries
}

function entryProblem(entry: unknown): string | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return 'expected an object.'
  const {markets, outdatedMarkets} = entry as Entry
  if (markets !== undefined) {
    if (typeof markets !== 'object' || markets === null || Array.isArray(markets)) return '"markets" must map market handles to text.'
    for (const [handle, value] of Object.entries(markets)) {
      if (typeof value !== 'string' && value !== null) return `"markets.${handle}" must be text.`
    }
  }
  if (outdatedMarkets !== undefined && (!Array.isArray(outdatedMarkets) || outdatedMarkets.some((h) => typeof h !== 'string'))) {
    return '"outdatedMarkets" must be a list of market handles.'
  }
  return undefined
}
