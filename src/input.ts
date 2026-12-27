import type { Voice } from './engine';

/** Where a hit came from; latency calibration is stored per kind. */
export type InputKind = 'keyboard' | 'midi' | 'trigger';

export const INPUT_KINDS: readonly InputKind[] = ['keyboard', 'midi', 'trigger'];

export const INPUT_LABEL: Readonly<Record<InputKind, string>> = {
  keyboard: 'Tap / Space',
  trigger: 'Trigger box',
  midi: 'MIDI kit',
};

/** Drum names in setup and play, where the hi-hat line is also the one for tapping. */
export const DRUM_LABEL: Readonly<Record<Voice, string>> = { hihat: 'Hi-hat / Tap', snare: 'Snare', kick: 'Kick pedal' };

/** Drums an input can play: tapping and the trigger box have a single surface, a MIDI kit has them all. */
export const drumsFor = (input: InputKind): readonly Voice[] => (input === 'midi' ? ['hihat', 'snare', 'kick'] : ['hihat']);

/**
 * `voice`: the pad hit on a MIDI kit (snare, hi-hat or kick); always 'hihat' for other inputs.
 * `velocity`: how hard the hit was, 1–127 (MIDI
 * velocity, or the trigger box's peak); absent for keyboard/TAP hits, which have no intensity.
 */
export type HitHandler = (timeMs: number, kind: InputKind, voice: Voice, velocity?: number) => void;

/**
 * Whether a hit counts while playing `drum` with `input`: only hits from that input do. A MIDI
 * pad for another drum counts until the app has heard the drum's own pad (`ownPadHeard`): a
 * single practice pad then works for any drum, while on a full kit the other pads are ignored.
 */
export const hitCounts = (input: InputKind, drum: Voice, kind: InputKind, voice: Voice, ownPadHeard: boolean): boolean =>
  kind === input && (kind !== 'midi' || voice === drum || !ownPadHeard);

const TEXT_INPUT_TYPES = new Set(['text', 'number', 'search', 'email', 'url', 'tel', 'password']);

/** True when keystrokes should go to a text-like field instead of being treated as hits. */
export function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  return target instanceof HTMLElement && target.isContentEditable;
}

/** Spacebar → hit, at the key event's timestamp. Returns a detach function. */
export function attachKeyboard(onHit: HitHandler): () => void {
  const isSpace = (e: KeyboardEvent): boolean => e.code === 'Space' || e.key === ' ';
  const down = (e: KeyboardEvent): void => {
    if (isTextEntry(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!isSpace(e)) return;
    // Stops page scroll and keeps focused buttons from being activated.
    e.preventDefault();
    if (!e.repeat) onHit(e.timeStamp, 'keyboard', 'hihat');
  };
  const up = (e: KeyboardEvent): void => {
    if (isSpace(e) && !isTextEntry(e.target)) e.preventDefault();
  };
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  return () => {
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
  };
}

/** Pointer-down on the element → hit. */
export function attachTapButton(button: HTMLElement, onHit: HitHandler): void {
  button.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    onHit(e.timeStamp, 'keyboard', 'hihat');
  });
}
