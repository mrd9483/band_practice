import type { ExtraVoice, SessionConfig, Voice } from './engine';
import { parseStoredConfig, parseStoredLine, parseStoredLines, parseStoredPattern } from './config';
import { parseHistory, type HistoryEntry } from './history';
import { mainDrum, type KitLines } from './notation/pattern';

const CONFIG_KEY = 'metro-practice.config.v1';
const LINES_KEY = 'metro.pattern.v3';
/** One-measure lines saved by versions before 5.0; read once, when LINES_KEY is missing. */
const PATTERN_KEY = 'metro.pattern.v2';
const LINE_KEYS: Record<ExtraVoice, string> = { hihat: 'metro.hihat.v1', kick: 'metro.kick.v1' };
const HISTORY_KEY = 'metro-practice.history.v1';

export function readKey(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeKey(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode / quota): persistence is best-effort.
  }
}

export const loadConfig = (): SessionConfig => parseStoredConfig(readKey(CONFIG_KEY));
export const saveConfig = (c: SessionConfig): void => writeKey(CONFIG_KEY, JSON.stringify(c));
/** Every line of the current pattern. */
export function loadLines(config: SessionConfig): KitLines {
  const beats = config.beatsPerMeasure;
  return (
    parseStoredLines(readKey(LINES_KEY)) ?? {
      snare: [parseStoredPattern(readKey(PATTERN_KEY), config)],
      hihat: [parseStoredLine(readKey(LINE_KEYS.hihat), beats)],
      kick: [parseStoredLine(readKey(LINE_KEYS.kick), beats)],
    }
  );
}
const DRUM_KEY = 'metro.drum.v1';
/** The drum being played; the first one `lines` has notes for when none is stored. */
export function loadDrum(lines: KitLines): Voice {
  const stored = readKey(DRUM_KEY);
  return stored === 'snare' || stored === 'hihat' || stored === 'kick' ? stored : mainDrum(lines);
}
export const saveDrum = (drum: Voice): void => writeKey(DRUM_KEY, drum);
export const saveLines = (lines: KitLines): void => writeKey(LINES_KEY, JSON.stringify(lines));
export const loadHistory = (): HistoryEntry[] => parseHistory(readKey(HISTORY_KEY));
export const saveHistory = (h: readonly HistoryEntry[]): void =>
  writeKey(HISTORY_KEY, JSON.stringify(h));
export const clearHistory = (): void => writeKey(HISTORY_KEY, null);
