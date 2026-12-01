/**
 * An expected failure (bad input, missing auth, theme not found…).
 *
 * The host CLI's error handler recognizes its own fatal errors by duck typing: an error with an
 * own `type` property is rendered as-is, and only `type === 2` (Bug) gets a stack trace and is
 * reported to Shopify's error tracking. oclif's `this.error()` would be treated as a bug, because
 * the CLI's `instanceof CLIError` check doesn't match this plugin's copy of @oclif/core.
 */
export class AbortError extends Error {
  // FatalErrorType.Abort in @shopify/cli-kit
  readonly type = 0

  constructor(message: string, readonly tryMessage?: string) {
    super(message)
    this.name = 'AbortError'
  }
}
