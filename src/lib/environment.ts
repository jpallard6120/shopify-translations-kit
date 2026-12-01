import {existsSync, readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {parse as parseToml} from 'smol-toml'
import {AbortError} from './errors.js'

export const ENVIRONMENTS_FILE = 'shopify.theme.toml'

/** Like core: look for shopify.theme.toml from --path (or the cwd) upward. */
export function findEnvironmentsFile(from: string): string | undefined {
  let dir = resolve(from)
  for (;;) {
    const candidate = join(dir, ENVIRONMENTS_FILE)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

export interface LoadedEnvironment {
  file: string
  values: Record<string, unknown>
}

/**
 * Load `[environments.<name>]` from shopify.theme.toml. Returns undefined when the file or the
 * environment doesn't exist (core warns and carries on, so callers decide whether to warn).
 */
export function loadEnvironment(name: string, from: string): LoadedEnvironment | undefined {
  const file = findEnvironmentsFile(from)
  if (!file) return undefined
  let parsed: {environments?: Record<string, unknown>}
  try {
    parsed = parseToml(readFileSync(file, 'utf8')) as typeof parsed
  } catch (error) {
    throw new AbortError(`Couldn't parse ${file}.`, error instanceof Error ? error.message : String(error))
  }
  const values = parsed.environments?.[name]
  if (!values || typeof values !== 'object') return undefined
  return {file, values: values as Record<string, unknown>}
}

/**
 * The store core theme commands remember from the last `--store` they were given
 * (`themeStore` in the CLI's `shopify-cli-theme-conf` settings). Read-only; never written.
 */
export function rememberedThemeStore(): string | undefined {
  const file = join(confDir('shopify-cli-theme-conf'), 'config.json')
  try {
    const value = (JSON.parse(readFileSync(file, 'utf8')) as {themeStore?: unknown}).themeStore
    return typeof value === 'string' && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/** Where the `conf` package (used by the CLI) keeps settings for a project, per platform. */
function confDir(projectName: string): string {
  const name = `${projectName}-nodejs`
  switch (process.platform) {
    case 'darwin':
      return join(homedir(), 'Library', 'Preferences', name)
    case 'win32':
      return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), name, 'Config')
    default:
      return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), name)
  }
}
