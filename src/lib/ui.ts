import type {Config} from '@oclif/core'
import {readdirSync} from 'node:fs'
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

/**
 * Load the host CLI's own UI components (the ones `shopify theme pull` uses), so prompts look and
 * behave like core commands. The CLI ships them as a bundle chunk named `dist/ui-<hash>.js` whose
 * hash changes per release, so it's located by pattern and checked by its exports.
 * Returns undefined if this CLI version doesn't expose them that way.
 */
export function loadHostUi(config: Config): Promise<HostUi | undefined> {
  cached ??= (async () => {
    const dist = join(config.root, 'dist')
    let candidates: string[]
    try {
      candidates = readdirSync(dist).filter((name) => /^ui-[A-Za-z0-9]+\.js$/.test(name))
    } catch {
      return undefined
    }
    for (const name of candidates) {
      try {
        const mod = (await import(pathToFileURL(join(dist, name)).href)) as Partial<HostUi>
        if (typeof mod.renderAutocompletePrompt === 'function' && typeof mod.renderConfirmationPrompt === 'function') {
          return mod as HostUi
        }
      } catch {
        // not the module we're looking for
      }
    }
    return undefined
  })()
  return cached
}

/** Prompts need a terminal on both ends; CI and piped runs must pass flags instead. */
export const isInteractive = (): boolean => Boolean(process.stdin.isTTY && process.stderr.isTTY) && !process.env.CI
