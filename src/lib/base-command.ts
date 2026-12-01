import {Command, Errors, Flags} from '@oclif/core'
import {existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {AdminClient, DEFAULT_API_VERSION} from './admin.js'
import {AbortError} from './errors.js'
import {type Theme, getTheme, listThemes, themeNumericId} from './resources.js'
import {isInteractive, loadHostUi} from './ui.js'

const ROLE_LABELS: Record<string, string> = {MAIN: 'Live', UNPUBLISHED: 'Unpublished', DEVELOPMENT: 'Development', DEMO: 'Demo', ARCHIVED: 'Archived', LOCKED: 'Locked'}
const roleLabel = (role: string): string => ROLE_LABELS[role] ?? role.charAt(0) + role.slice(1).toLowerCase()

/** Accept "my-shop", "my-shop.myshopify.com" or a full URL, like the core CLI does. */
export function normalizeStore(input: string): string {
  const host = input.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase()
  return host.includes('.') ? host : `${host}.myshopify.com`
}

export abstract class TranslationsCommand extends Command {
  // Flag names and env vars mirror the core `shopify theme` commands.
  static baseFlags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL. It can be the store prefix (example) or the full myshopify.com URL (example.myshopify.com).',
      env: 'SHOPIFY_FLAG_STORE',
      required: true,
    }),
    path: Flags.string({
      description: 'The path to your theme directory. translations/ is read from and written to here.',
      env: 'SHOPIFY_FLAG_PATH',
      default: '.',
    }),
    'api-version': Flags.string({
      description: 'Admin API version.',
      default: DEFAULT_API_VERSION,
      hidden: true,
    }),
  }

  protected admin!: AdminClient

  protected createAdmin(store: string, apiVersion: string): AdminClient {
    this.admin = new AdminClient(this.config, normalizeStore(store), apiVersion)
    return this.admin
  }

  /** Resolve --path and make sure it's a theme directory, so translations/ never lands somewhere random. */
  protected resolvePath(path: string): string {
    const root = resolve(path)
    if (!existsSync(join(root, 'templates')) && !existsSync(join(root, 'config', 'settings_schema.json'))) {
      this.abort(`${root} doesn't look like a theme directory (no templates/ or config/settings_schema.json).`, 'Run the command from your theme folder, or pass --path.')
    }
    return root
  }

  /**
   * Resolve the theme to work on, like the core theme commands: --theme, else --live, else an
   * interactive picker (the CLI's own), grouped by role. Without a terminal, a flag is required.
   */
  protected async selectTheme(options: {theme?: string; live?: boolean; liveTheme: Theme; header: string}): Promise<Theme> {
    if (options.theme !== undefined) {
      if (!/^\d+$/.test(options.theme)) this.abort(`Invalid theme ID: ${options.theme}`)
      return getTheme(this.admin, options.theme)
    }
    if (options.live) return options.liveTheme

    if (!isInteractive()) this.abort('No theme selected.', 'Pass --theme <id> or --live.')
    const ui = await loadHostUi(this.config)
    if (!ui) this.abort("This Shopify CLI version doesn't expose its theme picker to plugins.", 'Pass --theme <id> or --live.')

    const themes = await listThemes(this.admin)
    // Live first, then the rest in API order; groups follow the order they first appear.
    themes.sort((a, b) => Number(b.role === 'MAIN') - Number(a.role === 'MAIN'))
    return ui.renderAutocompletePrompt({
      message: options.header,
      choices: themes.map((theme) => ({label: `${theme.name} #${themeNumericId(theme.id)}`, value: theme, group: roleLabel(theme.role)})),
    })
  }

  /** Ask before writing to the published theme (interactive), or require --allow-live (non-interactive). */
  protected async confirmLiveWrite(theme: Theme, allowLive: boolean): Promise<void> {
    if (theme.role !== 'MAIN' || allowLive) return
    const ui = isInteractive() ? await loadHostUi(this.config) : undefined
    if (!ui) this.abort(`"${theme.name}" is the live theme.`, 'Pass --allow-live to write translations to it.')
    const confirmed = await ui.renderConfirmationPrompt({
      message: `Write translations to the live theme "${theme.name}"? Shoppers see the change immediately.`,
      confirmationMessage: 'Yes, write to the live theme',
      cancellationMessage: 'No, cancel',
      defaultValue: false,
    })
    if (!confirmed) this.abort('Cancelled. Nothing was written.')
  }

  /** Expected failure: rendered by the CLI as a plain error box, no stack trace. */
  protected abort(message: string, tryMessage?: string): never {
    throw new AbortError(message, tryMessage)
  }

  /**
   * Make every failure something the host CLI renders as an expected error. Without this, flag
   * parsing errors (CLIError from this plugin's copy of @oclif/core) and plugin bugs would be
   * classified as CLI bugs: shown with a CLI stack trace and reported to Shopify's error tracking.
   */
  async catch(error: Error & {type?: unknown}): Promise<unknown> {
    if (Object.prototype.hasOwnProperty.call(error, 'type')) throw error
    if (error instanceof Errors.CLIError) throw new AbortError(error.message)
    throw new AbortError(`Unexpected error in shopify-translations-kit: ${error.message}`, error.stack)
  }

  protected async finally(error: Error | undefined): Promise<unknown> {
    this.admin?.dispose()
    return super.finally(error)
  }
}
