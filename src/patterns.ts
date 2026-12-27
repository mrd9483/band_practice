import { MAX_BEATS } from './config';
import { configPattern, UUID, type HistoryEntry } from './history';
import type { Voice } from './engine';
import { lineHasNotes, mainDrum, onlyDrum, parseKitLines, toKitSteps, type KitLines } from './notation/pattern';

/** A pattern the player saved under a name: the drum to play, its meter and every line (the other drums are a guide); tempo and session options aren't part of it. */
export interface SavedPattern {
  /** UUID (crypto.randomUUID in the browser). */
  id: string;
  /** 1..MAX_PATTERN_NAME chars after trim. */
  name: string;
  /** The drum it is for; that line has at least one note. */
  drum: Voice;
  beatsPerMeasure: number;
  lines: KitLines;
  /** ISO date; newest wins when merging. */
  updatedAt: string;
}

export const MAX_PATTERN_NAME = 80;

/** Validates one stored or uploaded pattern (also used by the API); null if malformed. The name comes back trimmed. */
export function parseSavedPattern(data: unknown): SavedPattern | null {
  if (typeof data !== 'object' || data === null) return null;
  const { id, name, beatsPerMeasure: beats, lines: rawLines, drum: rawDrum, updatedAt } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_PATTERN_NAME) return null;
  if (typeof beats !== 'number' || !Number.isInteger(beats) || beats < 1 || beats > MAX_BEATS) return null;
  if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) return null;
  const lines = parseKitLines(rawLines, beats);
  if (!lines) return null;
  const drum = rawDrum === undefined ? mainDrum(lines) : rawDrum;
  if ((drum !== 'snare' && drum !== 'hihat' && drum !== 'kick') || !lineHasNotes(lines[drum])) return null;
  return { id, name: trimmed, drum, beatsPerMeasure: beats, lines, updatedAt };
}

/** Stored or downloaded patterns (a JSON array); malformed ones are dropped, corrupt data yields []. */
export function parseSavedPatterns(raw: string | null): SavedPattern[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  return Array.isArray(data) ? data.flatMap((d) => parseSavedPattern(d) ?? []) : [];
}

/** Every pattern from both lists, once per id: the one with the newer updatedAt (the cloud's on a tie), sorted by name. */
export function mergePatterns(cloud: readonly SavedPattern[], local: readonly SavedPattern[]): SavedPattern[] {
  const byId = new Map<string, SavedPattern>();
  for (const pattern of [...cloud, ...local]) {
    const seen = byId.get(pattern.id);
    if (!seen || Date.parse(pattern.updatedAt) > Date.parse(seen.updatedAt)) byId.set(pattern.id, pattern);
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Names for history patterns, by their text (`HistoryEntry.pattern`): the saved pattern with
 * those notes, else the name it was last played under. Sessions from before names were
 * recorded get one this way too. `entries` are newest first.
 */
export function patternNames(
  saved: readonly SavedPattern[],
  entries: ReadonlyArray<Pick<HistoryEntry, 'pattern' | 'patternName'>>,
): Map<string, string> {
  const names = new Map<string, string>();
  const add = (text: string, name: string | undefined): void => {
    if (name !== undefined && !names.has(text)) names.set(text, name);
  };
  for (const p of saved) {
    const grid = toKitSteps(onlyDrum(p.lines, p.drum), p.beatsPerMeasure);
    add(configPattern({ ...grid, measures: p.lines.snare.length }), p.name);
  }
  for (const e of entries) add(e.pattern, e.patternName);
  return names;
}
