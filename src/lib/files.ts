import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {dirname, join, relative} from 'node:path'
import {AbortError} from './errors.js'

/** One translation as stored in the repo: source text, translation, and Shopify's outdated flag. */
export type Entry = {[locale: string]: string | null | boolean | undefined; outdated?: boolean}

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
    for (const [key, entry] of Object.entries(parsed)) entries.push({locale, file, key, entry})
  }
  return entries
}
