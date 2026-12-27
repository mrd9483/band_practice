import type { CloudSync } from './cloud/sync';
import { mergePatterns, parseSavedPattern, parseSavedPatterns, type SavedPattern } from './patterns';
import { readKey, writeKey } from './storage';

const PATTERNS_KEY = 'metro-practice.patterns.v1';
/** Ids of patterns saved on this device whose latest version the account doesn't have yet. */
const PENDING_KEY = 'metro-practice.patterns-pending.v1';

function parseIds(raw: string | null): string[] {
  try {
    const data: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(data) ? data.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The saved patterns: saved locally first, then uploaded when signed in. A pattern saved while
 * signed out or whose upload failed stays pending (persisted) and is uploaded by the next
 * `refresh()`. A synced pattern missing from the account was deleted on another device and is
 * dropped by `refresh()`. `onChange` receives the list (sorted by name) after every change.
 */
export class PatternStore {
  private list: SavedPattern[];
  private readonly pending: Set<string>;
  /** Patterns deleted on this page, kept out of a pattern list fetched before the delete landed. */
  private readonly deleted = new Set<string>();
  private running: Promise<void> | null = null;

  constructor(
    private readonly sync: CloudSync,
    private readonly onChange: (patterns: SavedPattern[]) => void,
  ) {
    this.list = parseSavedPatterns(readKey(PATTERNS_KEY));
    this.pending = new Set(parseIds(readKey(PENDING_KEY)).filter((id) => this.list.some((p) => p.id === id)));
  }

  /** Every pattern, sorted by name. Treat as read-only; changes go through save / remove. */
  get patterns(): SavedPattern[] {
    return this.list;
  }

  /**
   * Stores `pattern` (stamped with the current time) locally, then uploads it when signed in;
   * a failed upload is retried by the next refresh. Rejects only for an invalid pattern.
   */
  async save(pattern: SavedPattern): Promise<void> {
    const next = parseSavedPattern({ ...pattern, updatedAt: new Date().toISOString() });
    if (!next) throw new Error('Invalid saved pattern');
    this.deleted.delete(next.id);
    this.setPending(next.id, true);
    this.setPatterns(mergePatterns([next], this.list.filter((p) => p.id !== next.id)));
    if (this.sync.signedIn) await this.upload(next);
  }

  /**
   * Deletes a pattern. Signed in, the account copy goes first and a failure throws, leaving the
   * pattern in place; signed out, only the local copy is removed.
   */
  async remove(id: string): Promise<void> {
    this.deleted.add(id);
    try {
      await this.sync.deletePattern(id);
    } catch (err) {
      this.deleted.delete(id);
      throw err;
    }
    this.setPending(id, false);
    this.setPatterns(this.list.filter((p) => p.id !== id));
  }

  /** When signed in: uploads pending patterns, then merges in the account's patterns; one run at a time. */
  refresh(): Promise<void> {
    if (!this.sync.signedIn) return Promise.resolve();
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    for (const id of [...this.pending]) {
      const pattern = this.list.find((p) => p.id === id);
      if (pattern) await this.upload(pattern);
      else this.setPending(id, false);
    }
    const cloud = await this.sync.fetchPatterns();
    if (!cloud) return;
    const cloudIds = new Set(cloud.map((p) => p.id));
    this.setPatterns(
      mergePatterns(
        cloud.filter((p) => !this.deleted.has(p.id)),
        this.list.filter((p) => cloudIds.has(p.id) || this.pending.has(p.id)),
      ),
    );
  }

  /** Uploads `pattern`; it stops being pending only if it is still the stored version afterwards. */
  private async upload(pattern: SavedPattern): Promise<void> {
    try {
      await this.sync.putPattern(pattern);
    } catch (err) {
      console.warn('Pattern upload failed; will retry', pattern.id, err);
      return;
    }
    if (this.list.some((p) => p === pattern)) this.setPending(pattern.id, false);
  }

  private setPending(id: string, pending: boolean): void {
    if (this.pending.has(id) === pending) return;
    if (pending) this.pending.add(id);
    else this.pending.delete(id);
    writeKey(PENDING_KEY, JSON.stringify([...this.pending]));
  }

  private setPatterns(patterns: SavedPattern[]): void {
    this.list = patterns;
    writeKey(PATTERNS_KEY, JSON.stringify(patterns));
    this.onChange(patterns);
  }
}
