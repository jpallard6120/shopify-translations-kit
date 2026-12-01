/**
 * A one-line progress bar on stderr:  Fetching translations  ██████████░░░░░░░░░░  52% (13/25)
 *
 * Only drawn in an interactive terminal (not in CI or when stderr is piped), so logs stay clean.
 * The stderr writer is captured at load time: AdminClient temporarily replaces process.stderr.write
 * while it runs `store execute`, and the bar must keep writing to the real terminal.
 */
const writeStderr = process.stderr.write.bind(process.stderr)

const WIDTH = 24

export class ProgressBar {
  private done = 0
  private active = false
  private readonly enabled = Boolean(process.stderr.isTTY) && !process.env.CI

  constructor(
    private readonly label: string,
    private readonly total: number,
  ) {}

  start(): this {
    this.active = this.enabled && this.total > 0
    this.render()
    return this
  }

  tick(count = 1): void {
    this.done = Math.min(this.total, this.done + count)
    this.render()
  }

  /** Clear the line so the next log or error starts clean. Safe to call more than once. */
  stop(): void {
    if (!this.active) return
    this.active = false
    writeStderr('\r\u001B[2K')
  }

  private render(): void {
    if (!this.active) return
    const ratio = this.total === 0 ? 1 : this.done / this.total
    const filled = Math.round(ratio * WIDTH)
    const bar = '█'.repeat(filled) + '░'.repeat(WIDTH - filled)
    const percent = `${Math.floor(ratio * 100)}%`.padStart(4)
    writeStderr(`\r\u001B[2K${this.label}  ${bar} ${percent} (${this.done}/${this.total})`)
  }
}
