import { median } from '../calibration';
import { LEVEL_MS } from './protocol';

const BUCKET_LEVELS = 1000 / LEVEL_MS;
const MAX_BUCKETS = 60;
/** One-second buckets needed before the clock rate is trusted. */
const MIN_BUCKETS = 6;
/** Buckets apart for a rate sample; a lost line then upsets only a few samples of the median. */
const MAX_LAG = 10;
/** Recent hits compared to find the least-delayed one. */
const HIT_WINDOW_MS = 20_000;
const WRAP_US = 2 ** 32;

/**
 * Converts the box's hit times to performance.now() times.
 *
 * Lines arrive a varying few ms late (USB, a busy page), while the box's own timestamps are
 * exact but run on a clock that can be off by several ms per second. The steady level lines
 * give the rate between the clocks; the least-delayed recent hit gives the offset. A constant
 * delay remains, which latency calibration measures.
 */
export class BoardClock {
  private levels = 0;
  private bucketMin = Infinity;
  /** Per second of levels: how far arrivals ran ahead of the box's clock, at the least delay. */
  private buckets: number[] = [];
  private lastUs: number | null = null;
  private boardMs = 0;
  private hits: Array<{ boardMs: number; at: number }> = [];

  /** Computer ms per box ms; null until enough levels came in. */
  get rate(): number | null {
    const n = this.buckets.length;
    if (n < MIN_BUCKETS) return null;
    const lag = Math.min(MAX_LAG, n >> 1);
    const slopes = this.buckets.slice(lag).map((b, i) => (b - this.buckets[i]) / (lag * 1000));
    return 1 + median(slopes);
  }

  /** A level line arrived at `at` (performance.now() ms). */
  level(at: number): void {
    this.bucketMin = Math.min(this.bucketMin, at - this.levels * LEVEL_MS);
    if (++this.levels % BUCKET_LEVELS !== 0) return;
    this.buckets.push(this.bucketMin);
    if (this.buckets.length > MAX_BUCKETS) this.buckets.shift();
    this.bucketMin = Infinity;
  }

  /**
   * performance.now() time of a hit at box time `boardUs`; `at` is the same moment as told by
   * the line's arrival (arrival minus the known peak window and transmission time).
   */
  hit(boardUs: number, at: number): number {
    if (this.lastUs !== null) this.boardMs += ((boardUs - this.lastUs + WRAP_US) % WRAP_US) / 1000;
    this.lastUs = boardUs;
    const now = this.boardMs;
    this.hits = this.hits.filter((h) => now - h.boardMs <= HIT_WINDOW_MS);
    this.hits.push({ boardMs: now, at });
    const rate = this.rate;
    if (rate === null) return at;
    return Math.min(...this.hits.map((h) => h.at + (now - h.boardMs) * rate));
  }
}
