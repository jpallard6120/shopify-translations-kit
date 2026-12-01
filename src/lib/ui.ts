import type {Config} from '@oclif/core'
import {readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

export interface AutocompleteChoice<T> {
  label: string
  value: T
  group?: string
}

/** The subset of @shopify/cli-kit's `ui` module the plugin uses. */
export interface HostUi {
  renderAutocompletePrompt<T>(options: {message: string; choices: AutocompleteChoice<T>[]}): Promise<T>
  renderConfirmationPrompt(options: {
    message: string
    confirmationMessage?: string
    cancellationMessage?: string
    defaultValue?: boolean
  }): Promise<boolean>
}

let cached: Promise<HostUi | undefined> | undefined

// Bundled chunks keep cli-kit's public names in their export list: `export{k as renderAutocompletePrompt,…}`
const EXPORTS_PROMPTS = (source: string): boolean =>
  /\bas renderAutocompletePrompt\b/.test(source) && /\bas renderConfirmationPrompt\b/.test(source)

/**
 * Load the host CLI's own UI components (the ones `shopify theme pull` uses), so prompts look and
 * behave like core commands. They live in a bundle chunk whose name changes per release, so it's
 * searched for at runtime, never hardcoded:
 *   1. fast path: a chunk named `ui-<hash>.js` (the current layout, one file read);
 *   2. fallback: any chunk in dist/ that exports both prompts (~70 ms over the whole bundle),
 *      in case a release renames or splits it.
 * Every candidate is verified by importing it and checking the exports are functions.
 * Returns undefined if no chunk qualifies; callers then require --theme / --live.
 */
export function loadHostUi(config: Config): Promise<HostUi | undefined> {
  cached ??= (async () => {
    const dist = join(config.root, 'dist')
    let files: string[]
    try {
      files = readdirSync(dist).filter((name) => name.endsWith('.js'))
    } catch {
      return undefined
    }
    const byName = files.filter((name) => /^ui-[A-Za-z0-9]+\.js$/.test(name))
    const byContent = () => files.filter((name) => !byName.includes(name) && EXPORTS_PROMPTS(readSafe(join(dist, name))))
    return (await importFirst(dist, byName)) ?? (await importFirst(dist, byContent()))
  })()
  return cached
}

async function importFirst(dist: string, names: string[]): Promise<HostUi | undefined> {
  for (const name of names) {
    try {
      const mod = (await import(pathToFileURL(join(dist, name)).href)) as Partial<HostUi>
      if (typeof mod.renderAutocompletePrompt === 'function' && typeof mod.renderConfirmationPrompt === 'function') {
        return mod as HostUi
      }
    } catch {
      // not importable on its own; keep looking
    }
  }
  return undefined
}

function readSafe(path: string): string {
  try {
    return readFileSync(path, 'latin1')
  } catch {
    return ''
  }
}

/** Prompts need a terminal on both ends; CI and piped runs must pass flags instead. */
export const isInteractive = (): boolean => Boolean(process.stdin.isTTY && process.stderr.isTTY) && !process.env.CI
