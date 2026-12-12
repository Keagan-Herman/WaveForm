/**
 * spectrumHistory.ts
 *
 * A rolling record of the display spectrum for the modes that draw the recent past:
 * Ridgelines, the Spectrogram flyover and the Tunnel walls. One row is written per tick at a
 * fixed rate, so the scroll speed is the same at 30 fps and at 144 fps.
 *
 * Pure data with no three.js, so the bookkeeping can be tested. The modes share one record
 * and one texture made from it (see visualiser/spectrumHistoryTexture.ts).
 */

/** Display bars per row: the 128 log-spaced bars from AudioEngine.getFrequencyData(). */
export const HISTORY_BARS = 128
/** Rows kept. At 30 rows a second that is a little over four seconds. */
export const HISTORY_ROWS = 128
export const HISTORY_ROWS_PER_SECOND = 30
/** Longest gap between frames that still scrolls; a longer one is capped to this. */
const MAX_GAP_S = 0.25
/** After a gap this long (the visualiser was closed, the tab was hidden) the old rows are stale. */
const RESET_GAP_S = 1

export class SpectrumHistory {
  /** bars × rows values (0–255); row r starts at r * bars. */
  readonly data: Uint8Array<ArrayBuffer>
  /** Row that holds the newest spectrum. */
  head = 0
  /** Rows written since the last reset. */
  pushes = 0
  /** How far (0–1) the record is toward its next row, for smooth scrolling between rows. */
  phase = 0
  private lastTime = Number.NaN

  readonly bars: number
  readonly rows: number
  readonly rowsPerSecond: number

  constructor(bars: number, rows: number, rowsPerSecond: number) {
    this.bars = bars
    this.rows = rows
    this.rowsPerSecond = rowsPerSecond
    this.data = new Uint8Array(bars * rows)
  }

  /**
   * Moves the record on to `timeS` (seconds, any clock that only goes forward), writing
   * `spectrum` into every row that has fallen due. Calling it again with the same time does
   * nothing, so every mode can call it each frame and the record still moves once.
   * Returns true when at least one row was written.
   */
  advance(timeS: number, spectrum: ArrayLike<number>): boolean {
    if (Number.isNaN(this.lastTime)) {
      this.lastTime = timeS
      return false
    }
    const gap = timeS - this.lastTime
    if (!(gap > 0)) return false
    this.lastTime = timeS
    if (gap > RESET_GAP_S) this.clear()

    const due = this.phase + Math.min(gap, MAX_GAP_S) * this.rowsPerSecond
    // The epsilon keeps a gap of exactly one row (0.3 - 0.2 in floating point) from rounding down
    const whole = Math.floor(due + 1e-9)
    const rowsDue = Math.min(whole, this.rows)
    this.phase = Math.max(0, due - whole)
    for (let i = 0; i < rowsDue; i++) this.writeRow(spectrum)
    return rowsDue > 0
  }

  /** Index of the row that is `age` rows old (0 is the newest). */
  rowIndex(age: number): number {
    const clamped = Math.min(this.rows - 1, Math.max(0, Math.floor(age)))
    return (((this.head - clamped) % this.rows) + this.rows) % this.rows
  }

  /** Value of one bar in the row that is `age` rows old. */
  valueAt(bar: number, age: number): number {
    return this.data[this.rowIndex(age) * this.bars + bar]
  }

  clear(): void {
    this.data.fill(0)
    this.head = 0
    this.pushes = 0
    this.phase = 0
  }

  private writeRow(spectrum: ArrayLike<number>): void {
    this.head = (this.head + 1) % this.rows
    this.pushes++
    const start = this.head * this.bars
    const count = Math.min(this.bars, spectrum.length)
    for (let i = 0; i < count; i++) this.data[start + i] = spectrum[i]
    for (let i = count; i < this.bars; i++) this.data[start + i] = 0
  }
}

/**
 * Scroll state for lines that each stand for `rowsPerLine` rows of the record.
 *
 * Line i draws the row aged `i * rowsPerLine + ageOffset`, and every line sits `scroll` of a
 * line spacing further back than its resting place. Each line keeps showing the same moment
 * of music as it slides back, and when `scroll` wraps from 1 to 0 line i takes over exactly
 * what line i - 1 was showing, so nothing jumps.
 */
export function lineScroll(
  pushes: number,
  phase: number,
  rowsPerLine: number
): { ageOffset: number; scroll: number } {
  const step = Math.max(1, Math.floor(rowsPerLine))
  const ageOffset = ((pushes % step) + step) % step
  return { ageOffset, scroll: (ageOffset + phase) / step }
}
