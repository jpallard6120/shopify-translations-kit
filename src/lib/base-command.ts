import {Command, Errors, Flags} from '@oclif/core'
import {existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {AdminClient, DEFAULT_API_VERSION} from './admin.js'
import {AbortError} from './errors.js'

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
