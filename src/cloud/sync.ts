import { createAuthClient } from '@neon/auth';
import { parseHistory, type HistoryEntry } from '../history';
import type { SavedPattern } from '../patterns';
import { readKey, writeKey } from '../storage';
import { ApiError, CloudApi } from './api';

/**
 * 'checking': looking for a saved sign-in on load. 'unreachable': a request got no answer (no
 * connection, or the browser blocked it); it is retried on its own.
 */
export type SyncStatus = 'off' | 'checking' | 'signed-out' | 'syncing' | 'synced' | 'unreachable' | 'error';

export interface SyncState {
  status: SyncStatus;
  /** Display name of the signed-in user. */
  userName: string | null;
  /** Sessions saved on this device and not uploaded yet. */
  pending: number;
  /** Shown for 'unreachable' and 'error'. */
  message: string | null;
}

/** Sign-in services, each set up as an OAuth provider in Neon Auth. */
export type SignInProvider = 'google' | 'github';

const RETRY_MS = 30_000;
const PENDING_KEY = 'metro-practice.pending.v1';
/** Most queued sessions kept while signed out; older ones stay in local history only. */
const MAX_PENDING = 500;

/**
 * Cloud sessions plus local ones the cloud doesn't have (not uploaded yet, or saved before
 * sync existed), newest first. A local copy of an uploaded session wins when it still has
 * the per-hit data the cloud list omits, or centred results the cloud copy was saved without.
 */
export function mergeHistories(cloud: readonly HistoryEntry[], local: readonly HistoryEntry[]): HistoryEntry[] {
  const localById = new Map(local.flatMap((e) => (e.id ? [[e.id, e] as const] : [])));
  const cloudIds = new Set(cloud.map((e) => e.id));
  return [
    ...cloud.map((e) => {
      const copy = e.id ? localById.get(e.id) : undefined;
      return copy?.trace || (copy?.centred?.hold && !e.centred?.hold) ? copy : e;
    }),
    ...local.filter((e) => !e.id || !cloudIds.has(e.id)),
  ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

/**
 * Sign-in (Google or GitHub via Neon Auth) and upload of saved sessions. Sessions are always saved
 * locally first and queued; the queue uploads once signed in and online, and survives
 * reloads. `onCloudHistory` receives the account's sessions after each successful sync.
 */
export class CloudSync {
  private readonly auth;
  private readonly api;
  private state: SyncState;
  private pending: HistoryEntry[];
  private running: Promise<void> | null = null;
  private retryTimer: number | undefined;
  /** Sessions deleted on this page, kept out of a session list fetched before the delete landed. */
  private readonly deleted = new Set<string>();

  constructor(
    private readonly onState: (state: SyncState) => void,
    private readonly onCloudHistory: (sessions: HistoryEntry[]) => void,
  ) {
    const authUrl = import.meta.env.VITE_NEON_AUTH_URL;
    const apiUrl = import.meta.env.VITE_API_URL;
    this.auth = authUrl && apiUrl ? createAuthClient(authUrl) : null;
    this.api = apiUrl ? new CloudApi(apiUrl, () => this.bearer()) : null;
    this.pending = parseHistory(readKey(PENDING_KEY)).filter((e) => e.id);
    this.state = { status: this.auth ? 'checking' : 'off', userName: null, pending: this.pending.length, message: null };
    window.addEventListener('online', () => void this.retry());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.state.status === 'unreachable') void this.retry();
    });
  }

  get current(): SyncState {
    return this.state;
  }

  get signedIn(): boolean {
    return this.state.userName !== null;
  }

  /** Restores the session (also after returning from Google or GitHub) and syncs if signed in. */
  async start(): Promise<void> {
    if (!this.auth) return this.emit({});
    let user;
    try {
      const { data, error } = await this.auth.getSession();
      if (error) throw new Error(error.message);
      user = data?.user;
    } catch (err) {
      return this.unreachable(err);
    }
    if (!user) return this.emit({ status: 'signed-out' });
    this.emit({ userName: user.name || user.email });
    await this.sync();
  }

  /** Tries again now: the sign-in check if that never got an answer, else the sync. */
  retry(): Promise<void> {
    return this.signedIn ? this.sync() : this.start();
  }

  /** Leaves for the provider's sign-in page; throws when that can't start. */
  async signIn(provider: SignInProvider): Promise<void> {
    const result = await this.auth?.signIn.social({ provider, callbackURL: window.location.href });
    if (result?.error) throw new Error(result.error.message);
  }

  async signOut(): Promise<void> {
    await this.auth?.signOut();
    this.emit({ status: 'signed-out', userName: null, message: null });
  }

  /** Queues a just-saved session and uploads it when possible. */
  queue(entry: HistoryEntry): void {
    if (!this.auth || !entry.id) return;
    this.pending = [entry, ...this.pending].slice(0, MAX_PENDING);
    this.savePending();
    void this.sync();
  }

  /** A session with its per-hit data from the account, or null when unavailable. */
  async fetchSession(id: string): Promise<HistoryEntry | null> {
    if (!this.api || !this.signedIn) return null;
    try {
      return await this.api.getSession(id);
    } catch {
      return null;
    }
  }

  /**
   * Removes a session from the upload queue and, when signed in, from the account. Throws
   * (leaving the queue untouched) when the account copy can't be deleted.
   */
  async deleteSession(id: string): Promise<void> {
    this.deleted.add(id);
    try {
      if (this.api && this.signedIn) await this.api.deleteSession(id);
    } catch (err) {
      this.deleted.delete(id);
      throw err;
    }
    if (!this.pending.some((e) => e.id === id)) return;
    this.pending = this.pending.filter((e) => e.id !== id);
    this.savePending();
  }

  /** The account's saved patterns, or null when signed out or the request failed. */
  async fetchPatterns(): Promise<SavedPattern[] | null> {
    if (!this.api || !this.signedIn) return null;
    try {
      return await this.api.listPatterns();
    } catch {
      return null;
    }
  }

  /** Uploads a pattern when signed in (no-op otherwise); throws when the upload fails. */
  async putPattern(pattern: SavedPattern): Promise<void> {
    if (this.api && this.signedIn) await this.api.putPattern(pattern);
  }

  /** Deletes a pattern from the account when signed in (no-op otherwise); throws when that fails. */
  async deletePattern(id: string): Promise<void> {
    if (this.api && this.signedIn) await this.api.deletePattern(id);
  }

  /** Deletes every session in the account and the upload queue. */
  async deleteAll(): Promise<void> {
    if (this.api && this.signedIn) await this.api.deleteAll();
    this.pending = [];
    this.savePending();
  }

  /** Uploads the queue, then fetches the account's sessions; one run at a time. */
  sync(): Promise<void> {
    if (!this.api || !this.signedIn) return Promise.resolve();
    this.running ??= (async () => {
      // A session queued during a pass is uploaded by another pass.
      do await this.run();
      while (this.state.status === 'synced' && this.pending.length > 0);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const api = this.api as CloudApi;
    this.emit({ status: 'syncing', message: null });
    try {
      // Oldest first, so an interrupted upload keeps the remaining queue in order.
      for (const entry of [...this.pending].reverse()) {
        if (this.deleted.has(entry.id as string)) continue; // deleted while this pass ran
        try {
          await api.putSession(entry as HistoryEntry & { id: string });
        } catch (err) {
          // The server rejects only malformed sessions with 400; retrying can't fix those.
          if (!(err instanceof ApiError && err.status === 400)) throw err;
          console.warn('Session rejected by the server', entry.id, err.message);
        }
        this.pending = this.pending.filter((e) => e.id !== entry.id);
        this.savePending();
      }
      this.onCloudHistory((await api.listSessions()).filter((e) => !e.id || !this.deleted.has(e.id)));
      this.emit({ status: 'synced' });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        this.emit({ status: 'error', message: 'Your sign-in expired. Sign in again to upload.' });
      } else if (err instanceof ApiError && err.status === 403) {
        this.emit({ status: 'error', message: 'This account isn’t allowed to save sessions here.' });
      } else if (err instanceof ApiError) {
        this.emit({ status: 'error', message: `Sync failed (${err.status}). It will retry with your next session.` });
      } else {
        this.unreachable(err);
      }
    }
  }

  /** The session's JWT; the SDK caches it until shortly before it expires, then fetches a new one. */
  private async bearer(): Promise<string | null> {
    const { data, error } = (await this.auth?.getSession()) ?? {};
    if (error) throw new Error(error.message);
    return data?.session?.token ?? null;
  }

  /** Reports that a request got no answer and schedules another try. */
  private unreachable(err: unknown): void {
    console.warn('Account not reachable', err);
    this.emit({
      status: 'unreachable',
      message: navigator.onLine
        ? `Can’t reach your account from ${window.location.origin}`
        : 'No internet connection',
    });
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => {
      if (this.state.status === 'unreachable') void this.retry();
    }, RETRY_MS);
  }

  private savePending(): void {
    writeKey(PENDING_KEY, JSON.stringify(this.pending));
    this.emit({});
  }

  private emit(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch, pending: this.pending.length };
    this.onState(this.state);
  }
}
