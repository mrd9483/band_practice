import { readKey, writeKey } from '../storage';
import { parseUltraStar, type Song } from './ultrastar';

export interface StoredSong {
  id: string;
  /** The UltraStar file as added. */
  text: string;
  song: Song;
}

const KEY = 'metro-practice.songs.v1';
/** Characters kept in all, so songs can't crowd the drum history out of the browser's storage. */
const MAX_CHARS = 1_500_000;

/** Songs added in this browser. They are never uploaded. */
export class SongStore {
  songs: StoredSong[] = [];

  constructor() {
    try {
      const stored: unknown = JSON.parse(readKey(KEY) ?? '[]');
      if (!Array.isArray(stored)) return;
      for (const { id, text } of stored as { id: string; text: string }[]) {
        try {
          this.songs.push({ id, text, song: parseUltraStar(text) });
        } catch {
          // Unreadable: skip it.
        }
      }
    } catch {
      // Unreadable: start empty.
    }
  }

  /** Adds a song, replacing one with the same title and artist; throws with a message for the user. */
  add(text: string): StoredSong {
    const song = parseUltraStar(text);
    const same = (s: StoredSong): boolean => s.song.title === song.title && s.song.artist === song.artist;
    const added = { id: this.songs.find(same)?.id ?? crypto.randomUUID(), text, song };
    const next = [...this.songs.filter((s) => !same(s)), added];
    if (next.reduce((n, s) => n + s.text.length, 0) > MAX_CHARS) {
      throw new Error('There’s no room for more songs. Remove one first.');
    }
    this.save(next);
    return added;
  }

  remove(id: string): void {
    this.save(this.songs.filter((s) => s.id !== id));
  }

  private save(songs: StoredSong[]): void {
    const json = JSON.stringify(songs.map(({ id, text }) => ({ id, text })));
    writeKey(KEY, json);
    if (readKey(KEY) !== json) throw new Error('The browser couldn’t save the song. Its storage may be full or turned off.');
    this.songs = songs.sort((a, b) => a.song.title.localeCompare(b.song.title));
  }
}
