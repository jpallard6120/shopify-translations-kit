import {Command, Errors, Flags, type Interfaces} from '@oclif/core'
import {existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {AdminClient, DEFAULT_API_VERSION} from './admin.js'
import {ENVIRONMENTS_FILE, loadEnvironment, rememberedThemeStore} from './environment.js'
import {AbortError} from './errors.js'
import {ProgressBar} from './progress.js'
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
      description:
        'Store URL. It can be the store prefix (example) or the full myshopify.com URL (example.myshopify.com). Defaults to the environment, then to the store your last `shopify theme` command used.',
      env: 'SHOPIFY_FLAG_STORE',
    }),
    environment: Flags.string({
      char: 'e',
      description: 'The environment to apply to the current command (from shopify.theme.toml). Without it, an environment named "default" is used if present.',
      env: 'SHOPIFY_FLAG_ENVIRONMENT',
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

  /**
   * Parse flags the way core theme commands do:
   * 1. command line and SHOPIFY_FLAG_* env vars;
   * 2. then the shopify.theme.toml environment (--environment, else one named "default"), for
   *    flags this command has and that weren't given explicitly;
   * 3. then, for the store only, the store core theme commands remember.
   */
  protected async parseWithEnvironment<T extends {flags?: Interfaces.FlagInput; baseFlags?: Interfaces.FlagInput}>(
    command: T,
  ): Promise<Interfaces.InferredFlags<NonNullable<T['flags']> & typeof TranslationsCommand.baseFlags> & {store: string}> {
    const {flags, raw} = (await this.parse(command as never)) as {
      flags: Record<string, unknown>
      raw: {type: string; flag?: string}[]
    }
    const defs: Record<string, {type: string; env?: string}> = {...command.baseFlags, ...command.flags} as never
    // Flags given on the command line, or through their SHOPIFY_FLAG_* env var, beat the environment.
    const explicit = new Set(raw.filter((r) => r.type === 'flag' && r.flag).map((r) => r.flag as string))
    for (const [name, def] of Object.entries(defs)) if (def.env && process.env[def.env] !== undefined) explicit.add(name)

    const requested = flags.environment as string | undefined
    const environmentName = requested ?? 'default'
    const environment = loadEnvironment(environmentName, flags.path as string)
    if (requested && !environment) this.warn(`Environment "${requested}" not found in ${ENVIRONMENTS_FILE}; ignoring it.`)

    const applied: string[] = []
    for (const [name, value] of Object.entries(environment?.values ?? {})) {
      const def = defs[name]
      if (!def || name === 'environment' || explicit.has(name)) continue
      // An explicit --theme/--live beats the environment's other one (they're mutually exclusive).
      if ((name === 'theme' && explicit.has('live')) || (name === 'live' && explicit.has('theme'))) continue
      if (def.type === 'boolean') {
        if (value !== true) continue // like core, environments can only turn boolean flags on
        flags[name] = true
      } else {
        flags[name] = String(value)
      }
      applied.push(`${name}: ${flags[name]}`)
    }
    if (flags.theme !== undefined && flags.live === true) {
      this.abort('Both a theme and --live are set.', `Check the "${environmentName}" environment in ${ENVIRONMENTS_FILE}.`)
    }
    if (applied.length > 0) this.log(`Using applicable flags from the "${environmentName}" environment: ${applied.join(', ')}`)

    flags.store ??= rememberedThemeStore()
    if (!flags.store) {
      this.abort(
        'A store is required.',
        `Pass --store example.myshopify.com, set SHOPIFY_FLAG_STORE, or add store to an environment in ${ENVIRONMENTS_FILE}.`,
      )
    }
    return flags as never
  }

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
    // Live first, then each role's themes together, roles in the order they first appear and themes
    // in API order. The picker prints a heading at every role change but sizes its box for one
    // heading per role, so a role split in two pushes the last themes out of view.
    const roleRank = new Map<string, number>([['MAIN', -1]])
    for (const theme of themes) if (!roleRank.has(theme.role)) roleRank.set(theme.role, roleRank.size)
    themes.sort((a, b) => roleRank.get(a.role)! - roleRank.get(b.role)!)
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

  /** Run a long phase with a progress bar; the bar is always cleared, even when fn throws. */
  protected async withProgress<R>(label: string, total: number, fn: (tick: () => void) => Promise<R>): Promise<R> {
    const bar = new ProgressBar(label, total).start()
    try {
      return await fn(() => bar.tick())
    } finally {
      bar.stop()
    }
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
