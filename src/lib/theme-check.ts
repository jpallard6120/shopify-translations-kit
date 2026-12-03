import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

/** Theme Check's config file; only this name, at the theme root, is read. */
export const THEME_CHECK_CONFIG = '.theme-check.yml'

/** Anchored at the theme root by the leading slash. */
export const TRANSLATIONS_IGNORE = '/translations/**'

const COMMENT = `# translations/ holds content translations (shopify-translations-kit), not theme files. It mirrors
# the theme layout, so without this Theme Check validates translations/<locale>/config/settings_schema.json
# as theme settings, and treats its templates/ and sections/ files as theme files.
`

export type ThemeCheckStatus = 'created' | 'updated' | 'present' | 'manual'

/**
 * Make Theme Check skip translations/: its path rules (settings_schema.json, templates/, sections/)
 * match anywhere in a path, so the mirrored files would be checked as theme files.
 *
 * The YAML is edited as text, never re-serialized, so comments and formatting survive. Only the
 * common shapes are edited: no file, no `ignore` key, or a block list under `ignore:`. An inline
 * `ignore: [...]` or `ignore: pattern` is left alone ('manual').
 */
export function ensureThemeCheckIgnore(root: string): ThemeCheckStatus {
  const path = join(root, THEME_CHECK_CONFIG)
  if (!existsSync(path)) {
    // A root config without `extends` still extends theme-check:recommended, so default checks are kept.
    writeFileSync(path, `${COMMENT}ignore:\n  - ${TRANSLATIONS_IGNORE}\n`)
    return 'created'
  }

  const content = readFileSync(path, 'utf8')
  const lines = content.split('\n')
  // Already ignored (any pattern naming the folder): respect what's there.
  if (lines.some((line) => !line.trimStart().startsWith('#') && /(^|[\s"'[,/*])translations\//.test(line))) return 'present'

  const keyIndex = lines.findIndex((line) => /^ignore\s*:/.test(line))
  if (keyIndex === -1) {
    const separator = content === '' || content.endsWith('\n') ? '' : '\n'
    writeFileSync(path, `${content}${separator}ignore:\n  - ${TRANSLATIONS_IGNORE}\n`)
    return 'updated'
  }
  if (!/^ignore\s*:\s*(#.*)?$/.test(lines[keyIndex])) return 'manual'

  // Match the existing items' indentation (YAML also allows `- item` at column 0 under a key).
  const firstItem = lines.slice(keyIndex + 1).find((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
  const indent = firstItem && /^\s*-/.test(firstItem) ? firstItem.match(/^\s*/)![0] : '  '
  lines.splice(keyIndex + 1, 0, `${indent}- ${TRANSLATIONS_IGNORE}`)
  writeFileSync(path, lines.join('\n'))
  return 'updated'
}
