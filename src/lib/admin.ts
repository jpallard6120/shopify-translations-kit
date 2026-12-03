import type {Config} from '@oclif/core'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {AbortError} from './errors.js'
import {isInteractive, loadHostUi} from './ui.js'

export const DEFAULT_API_VERSION = '2026-07'

/** Admin API scopes the `store auth` session needs for pull and push. */
export const REQUIRED_SCOPES = ['read_translations', 'write_translations', 'read_themes', 'read_locales', 'read_markets']

const authCommand = (store: string): string => `shopify store auth --store ${store} --scopes ${REQUIRED_SCOPES.join(',')}`

/** `store execute` has no usable stored auth for the store: none yet, expired, or revoked. */
export class StoreAuthRequiredError extends AbortError {}

/**
 * Admin GraphQL client that delegates to the host CLI's `store execute` command, in-process.
 * Auth (and token refresh) comes from the user's existing `shopify store auth` session, so this
 * plugin never touches tokens. The command class is run directly rather than through
 * `config.runCommand` so the CLI's prerun/postrun hooks (analytics, notices) fire once for the
 * user's command, not once per internal query.
 */
export class AdminClient {
  private readonly workDir = mkdtempSync(join(tmpdir(), 'shopify-translations-kit-'))
  private throttle: ThrottleStatus | undefined
  private authAttempted = false

  constructor(
    private readonly config: Config,
    private readonly store: string,
    private readonly apiVersion = DEFAULT_API_VERSION,
  ) {}

  async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    // Queries are safe to retry, but only transient failures (throttling, network) are worth it.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.execute<T>(query, variables, false)
      } catch (error) {
        if (attempt >= 5 || !isTransient(error)) throw error
        await sleep(Math.min(2000 * attempt, 10_000))
      }
    }
  }

  /** Mutations run once; a failure is reported, never replayed blindly. */
  async mutate<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    return this.execute<T>(query, variables, true)
  }

  dispose(): void {
    rmSync(this.workDir, {recursive: true, force: true})
  }

  /**
   * Without stored auth for the store, offer to log in (in a terminal) and retry once. Retrying a
   * mutation is safe here: `store execute` fails while loading auth, before sending anything.
   */
  private async execute<T>(query: string, variables: Record<string, unknown>, allowMutations: boolean): Promise<T> {
    try {
      return await this.executeOnce<T>(query, variables, allowMutations)
    } catch (error) {
      if (!(error instanceof StoreAuthRequiredError) || this.authAttempted || !isInteractive()) throw error
      this.authAttempted = true
      await this.authenticate(error)
      return this.executeOnce<T>(query, variables, allowMutations)
    }
  }

  /** Ask, then run the host CLI's `store auth` in-process: it opens the browser and stores the token. */
  private async authenticate(reason: StoreAuthRequiredError): Promise<void> {
    const command = this.config.findCommand('store:auth')
    if (!command) throw reason
    const ui = await loadHostUi(this.config)
    if (ui) {
      const confirmed = await ui.renderConfirmationPrompt({
        message: `${reason.message} Log in to ${this.store} now? Your browser opens to approve access to themes and translations.`,
        confirmationMessage: 'Yes, log in',
        cancellationMessage: 'No, cancel',
        defaultValue: true,
      })
      if (!confirmed) throw reason
    }
    const CommandClass = await command.load()
    const {error} = await runIsolated(
      () => CommandClass.run(['--store', this.store, '--scopes', REQUIRED_SCOPES.join(',')], this.config),
      {showOutput: true},
    )
    // On failure `store auth` has already rendered its own error.
    if (error !== undefined) throw new AbortError(`Couldn't log in to ${this.store}.`, `Try again, or run:\n  ${authCommand(this.store)}`)
  }

  private async executeOnce<T>(query: string, variables: Record<string, unknown>, allowMutations: boolean): Promise<T> {
    const command = this.config.findCommand('store:execute')
    if (!command) {
      throw new AbortError('This Shopify CLI has no `shopify store execute` command.', 'Update Shopify CLI.')
    }
    await this.waitForBudget()
    const outputFile = join(this.workDir, 'result.json')
    rmSync(outputFile, {force: true})
    const argv = [
      '--store', this.store,
      '--version', this.apiVersion,
      '--query', query,
      '--variables', JSON.stringify(variables),
      '--output-file', outputFile,
      '--json',
      '--no-input',
    ]
    if (allowMutations) argv.push('--allow-mutations')

    const CommandClass = await command.load()
    const captured = await runIsolated(() => CommandClass.run(argv, this.config))
    if (captured.error !== undefined) throw toAbortError(captured.error, captured.output, this.store)

    let result: {data?: T; errors?: unknown; extensions?: {cost?: {throttleStatus?: ThrottleStatus}}}
    try {
      result = JSON.parse(readFileSync(outputFile, 'utf8'))
    } catch {
      throw new AbortError('`shopify store execute` returned no result.', captured.output.trim() || undefined)
    }
    this.throttle = result.extensions?.cost?.throttleStatus ?? this.throttle
    if (result.errors) throw new AbortError('GraphQL operation failed.', JSON.stringify(result.errors, null, 2))
    return (result.data ?? result) as T
  }

  /**
   * Shopify's Admin API uses a leaky bucket (e.g. 2,000 points, refilling 100/s). Pulling stores
   * with many markets runs many ~200-point queries, so wait for the bucket to refill instead of
   * hitting THROTTLED errors.
   */
  private async waitForBudget(): Promise<void> {
    if (!this.throttle) return
    const {currentlyAvailable, restoreRate, maximumAvailable} = this.throttle
    const reserve = Math.min(MIN_AVAILABLE, maximumAvailable / 2)
    if (currentlyAvailable >= reserve || restoreRate <= 0) return
    await sleep(Math.ceil(((reserve - currentlyAvailable) / restoreRate) * 1000))
    this.throttle = {...this.throttle, currentlyAvailable: reserve}
  }
}

interface ThrottleStatus {
  maximumAvailable: number
  currentlyAvailable: number
  restoreRate: number
}

/** Keep at least this much query budget before sending the next query. */
const MIN_AVAILABLE = 500

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

class ExitIntercepted extends Error {
  constructor(readonly code: number | string | null | undefined) {
    super(`process.exit(${code ?? ''}) intercepted`)
  }
}

/**
 * Run a host CLI command in-process:
 * - stdout/stderr are buffered (only surfaced on failure), so `store execute`'s spinners don't
 *   interleave with our output; `showOutput` lets interactive commands (`store auth`) through;
 * - process.exit is intercepted: on failure the command renders its error and then exits the
 *   whole process (oclif's error handling), which would kill this command mid-run.
 */
async function runIsolated(fn: () => Promise<unknown>, {showOutput = false} = {}): Promise<{output: string; error?: unknown}> {
  const chunks: string[] = []
  const originalStdout = process.stdout.write
  const originalStderr = process.stderr.write
  const originalExit = process.exit
  const originalExitCode = process.exitCode
  const sink = (chunk: unknown, ...rest: unknown[]): boolean => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'))
    const callback = rest.find((arg) => typeof arg === 'function') as (() => void) | undefined
    callback?.()
    return true
  }
  if (!showOutput) {
    process.stdout.write = sink as typeof process.stdout.write
    process.stderr.write = sink as typeof process.stderr.write
  }
  process.exit = ((code?: number | string | null) => {
    throw new ExitIntercepted(code)
  }) as typeof process.exit
  try {
    await fn()
    return {output: chunks.join('')}
  } catch (error) {
    return {output: chunks.join(''), error}
  } finally {
    process.stdout.write = originalStdout
    process.stderr.write = originalStderr
    process.exit = originalExit
    process.exitCode = originalExitCode
  }
}

/** Turn a failed `store execute` run into an AbortError, using the JSON error it printed when available. */
function toAbortError(error: unknown, output: string, store: string): AbortError {
  // With --json, store execute renders failures as a JSON line: {"error":{"message","tryMessage",…}}.
  // In a terminal, the spinner's escape codes can precede it on the same line.
  for (const line of stripAnsi(output).split('\n').reverse()) {
    const start = line.indexOf('{"error"')
    if (start === -1) continue
    const trimmed = line.slice(start).trim()
    try {
      const parsed = JSON.parse(trimmed) as {error?: {message?: string; tryMessage?: string}}
      const message = parsed.error?.message
      if (!message) continue
      // "No stored app authentication found…", "Stored app authentication … is no longer valid.",
      // "Token refresh failed…": all fixed by logging in again.
      if (/No stored app authentication|authentication .*no longer valid|Token refresh failed/i.test(message)) {
        return new StoreAuthRequiredError(message, `Log in first:\n  ${authCommand(store)}`)
      }
      const graphqlMessages = graphqlErrorMessages(parsed.error?.tryMessage)
      if (graphqlMessages) return new AbortError(`${message} ${graphqlMessages}`)
      return new AbortError(message, parsed.error?.tryMessage)
    } catch {
      // not the JSON error line; keep looking
    }
  }
  const message = error instanceof ExitIntercepted ? '`shopify store execute` failed.' : error instanceof Error ? error.message : String(error)
  return new AbortError(message, stripAnsi(output).trim() || undefined)
}

/** `{"errors":[{"message":"Theme does not exist",…}]}` → "Theme does not exist" */
function graphqlErrorMessages(json: string | undefined): string | undefined {
  if (!json) return undefined
  try {
    const parsed = JSON.parse(json) as {errors?: {message?: string}[]}
    const messages = parsed.errors?.map((e) => e.message).filter(Boolean)
    return messages && messages.length > 0 ? messages.join('; ') : undefined
  } catch {
    return undefined
  }
}

function isTransient(error: unknown): boolean {
  const text = error instanceof AbortError ? `${error.message} ${error.tryMessage ?? ''}` : String(error)
  return /THROTTLED|\b429\b|\b50[234]\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up/i.test(text)
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\u001B\[[0-9;?]*[A-Za-z]/g, '')
