import '../style.css';
import { readKey, writeKey } from '../storage';
import { el } from '../ui/dom';
import { brand } from '../ui/topbar';
import { keepAwake } from '../wakeLock';
import { drawHighway, drawNoteLines, type Bar, type TracePoint } from './highway';
import { buildPhrase, buildRound, KEYS, noteNames, octaveFree, pitchClass, scaleOf, type Mode } from './notes';
import {
  BEAT_MS,
  isHit,
  isPast,
  newPhrase,
  NOTE_MS,
  noteIndexAt,
  PHRASE_MS,
  PHRASE_NOTES,
  type SungNote,
} from './phrase';
import { detectPitch, makeTracker, type Reading } from './pitch';
import { SongView } from './songView';
import { playTone, stopTones } from './tones';

/** Cents from the note that still count as on pitch. */
const TOLERANCE = 30;
/** Pitch readings kept on the graph. */
const TRACE_LENGTH = 240;
/** Time between pitch readings. */
const TICK_MS = 40;
/** The same for songs, whose notes can be very short. */
const SONG_TICK_MS = 25;
/** Practice: notes per round, how long to hold each, and the time allowed. */
const ROUND = 10;
const HOLD_MS = 1000;
const LIMIT_MS = 10000;
/** Practice: the played note plus a short silence, and the pause after each result. */
const PLAY_MS = 1750;
const GAP_MS = 1300;
/** Five notes: phrases per round, the run-up before the played and the sung phrase, and the pause on the result. */
const PHRASES = 5;
const LISTEN_LEAD_MS = 1000;
const SING_LEAD_MS = 3000;
const PHRASE_GAP_MS = 3500;
/** How far a smoothed pitch reading trails the voice. */
const READING_LAG_MS = 150;

/** On pitch, off pitch, out of key: the drums' result colours. */
type Verdict = 'perfect' | 'early' | 'missed';
type View = 'free' | 'practice' | 'phrase' | 'song';

// ---------- Controls ----------

const app = document.getElementById('app');
if (!app) throw new Error('#app missing');

const VOICES = [
  { low: 43, label: 'Low' },
  { low: 50, label: 'Middle' },
  { low: 57, label: 'High' },
];
const keySelect = el('select', {}, ...KEYS.map((k, i) => el('option', { value: String(i) }, k)));
const modeSelect = el('select', {}, el('option', { value: 'major' }, 'Major'), el('option', { value: 'minor' }, 'Minor'));
const voiceSelect = el('select', {}, ...VOICES.map((v) => el('option', { value: String(v.low) }, v.label)));
const voiceField = el('label', { class: 'field' }, el('span', {}, 'Voice'), voiceSelect);

const startButton = el('button', { type: 'button', class: 'play-button primary' });
const resetButton = el('button', { type: 'button' }, 'Reset score');
const againButton = el('button', { type: 'button' }, 'Hear it again');
const skipButton = el('button', { type: 'button' }, 'Skip');
const errorText = el('p', { class: 'form-error', role: 'alert' });

const noteText = el('div', { class: 'sing-note' });
const verdictText = el('div', { class: 'sing-verdict' });
const detailText = el('div', { class: 'sing-detail' });
const needle = el('div', { class: 'sing-needle' });
const holdFill = el('div', { class: 'sing-hold-fill' });
const holdBar = el('div', { class: 'sing-hold' }, holdFill);
const notePanel = el(
  'section',
  { class: 'card sing-panel' },
  noteText,
  verdictText,
  detailText,
  el('div', { class: 'sing-meter' }, needle),
  el('div', { class: 'sing-ends' }, el('span', {}, 'Flat'), el('span', {}, 'On pitch'), el('span', {}, 'Sharp')),
  holdBar,
);
const scaleRow = el('div', { class: 'sing-scale', role: 'group', 'aria-label': 'Notes in this key' });
const graph = el('canvas', { class: 'sing-graph', role: 'img', 'aria-label': 'The pitch you sang, against the notes in the key' });
const scoreText = el('p', { class: 'sing-score' });

const HINTS: Record<View, string> = {
  free:
    'The graph draws the pitch you sang. The lines across it are the notes in your key, so aim to sit on a line. ' +
    'Only notes you hold for a moment are judged; slides between notes are ignored. If you are on a voice call, mute or end it first, ' +
    'because the app hears that too. Some songs use notes outside their key on purpose, so an out-of-key note isn’t always a mistake. ' +
    'Audio stays on this device and isn’t recorded.',
  practice:
    'The app plays a note from your key. When it stops, sing “ahh” on that note and hold it until the bar fills, about one second. ' +
    'Any octave counts. You get 10 seconds per note and 10 notes per round. If you are on a voice call, mute or end it first. ' +
    'Audio stays on this device and isn’t recorded.',
  song:
    'Songs come from UltraStar files, the karaoke format with the notes and words of a song in one text file. Line by line, the app plays ' +
    'a line and you sing it back; Whole song scrolls through without stopping. Any octave counts, and you’re not judged on spoken notes. ' +
    'The app plays the tune, not the recording. Songs and audio stay on this device.',
  phrase:
    'The app plays five notes while they scroll past. Then they come around again and it’s your turn: sing each note as its bar crosses ' +
    'the orange line. A bar turns aqua once you’ve been on pitch for about half a second, and red if you miss it. Any octave counts. ' +
    `There are ${PHRASES} phrases per round. If you are on a voice call, mute or end it first. Audio stays on this device and isn’t recorded.`,
};
const hint = el('p', { class: 'hint' });

const songs = new SongView(
  scoreText,
  () => {
    updateControls();
    if (view === 'song' && !mic) songs.showIdle();
  },
  () => stop(),
);

// ---------- Layout ----------

const VIEWS: ReadonlyArray<{ id: View; label: string }> = [
  { id: 'free', label: 'Free singing' },
  { id: 'practice', label: 'Practice notes' },
  { id: 'phrase', label: 'Five notes' },
  { id: 'song', label: 'Songs' },
];
const tabList = el('nav', { class: 'tabs sing-tabs', role: 'tablist', 'aria-label': 'Sections' });
const tabButtons = new Map<View, HTMLButtonElement>();
for (const { id, label } of VIEWS) {
  const button = el('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': 'panel-sing' }, label);
  button.addEventListener('click', () => showView(id));
  tabButtons.set(id, button);
  tabList.append(button);
}
tabList.addEventListener('keydown', (ev) => {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  const i = VIEWS.findIndex((v) => v.id === view);
  const next = VIEWS[(i + (ev.key === 'ArrowRight' ? 1 : VIEWS.length - 1)) % VIEWS.length].id;
  showView(next);
  tabButtons.get(next)?.focus();
});

const keySetup = el(
  'section',
  { class: 'card sing-setup' },
  el('label', { class: 'field' }, el('span', {}, 'Key'), keySelect),
  el('label', { class: 'field' }, el('span', {}, 'Scale'), modeSelect),
  voiceField,
);
const panel = el(
  'div',
  { class: 'panel panel-play', role: 'tabpanel', id: 'panel-sing' },
  keySetup,
  songs.setup,
  errorText,
  el('div', { class: 'play-actions sing-actions' }, startButton, el('div', { class: 'row' }, resetButton, againButton, skipButton)),
  notePanel,
  songs.panel,
  scaleRow,
  el('section', { class: 'card' }, graph, scoreText),
  hint,
);
app.append(el('header', { class: 'topbar' }, brand('vocals'), tabList), panel);

// ---------- Saved choices ----------

const PREFS_KEY = 'metro-practice.singing.v1';

function loadPrefs(): void {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readKey(PREFS_KEY) ?? '{}');
    if (typeof parsed === 'object' && parsed !== null) stored = parsed as Record<string, unknown>;
  } catch {
    // Unreadable: keep the defaults.
  }
  for (const [select, value] of [[keySelect, stored.key], [modeSelect, stored.mode], [voiceSelect, stored.voice]] as const) {
    if ([...select.options].some((o) => o.value === value)) select.value = value as string;
  }
}
const savePrefs = (): void =>
  writeKey(PREFS_KEY, JSON.stringify({ key: keySelect.value, mode: modeSelect.value, voice: voiceSelect.value }));

// ---------- State ----------

interface Round {
  notes: number[];
  index: number;
  target: number;
  results: { pc: number; ok: boolean; cents: number | null }[];
  phase: 'play' | 'sing' | 'gap';
  /** When the 'play' or 'gap' phase ends. */
  until: number;
  /** Time left to sing the current note. */
  left: number;
  /** How long the note has been held. */
  held: number;
  /** Distances from the target while steady and near it, in semitones. */
  errors: number[];
}

/** A round of five-note phrases. */
interface PhraseRound {
  /** 0-based phrase in the round. */
  index: number;
  notes: SungNote[];
  phase: 'listen' | 'sing' | 'done';
  /** When the phrase's first note starts, or for 'done' when the next phrase begins. */
  at: number;
  trace: (TracePoint | null)[];
  /** Hits and notes sung in the phrases already finished. */
  hits: number;
  total: number;
  /** Distances from the notes while steady and near them, in semitones. */
  errors: number[];
}

let view: View = 'free';
let mic: { ctx: AudioContext; stream: MediaStream; analyser: AnalyserNode; buf: Float32Array<ArrayBuffer> } | null = null;
let round: Round | null = null;
let phrases: PhraseRound | null = null;
let track = makeTracker();
let lastTick = 0;
let lastHeard = 0;
/** MIDI note at the middle of the graph. */
let center = 60;
let trace: ({ midi: number; verdict: Verdict | null } | null)[] = [];
let score = { heard: 0, inKey: 0, good: 0 };

const key = (): number => Number(keySelect.value);
const mode = (): Mode => (modeSelect.value === 'minor' ? 'minor' : 'major');
const scale = (): number[] => scaleOf(key(), mode());
const nameOf = (midi: number): string => noteNames(key(), mode())[pitchClass(midi)];

// ---------- Display ----------

function say(note: string, verdict: string, detail = '', color: Verdict | null = null): void {
  noteText.textContent = note;
  verdictText.textContent = verdict;
  detailText.textContent = detail;
  notePanel.classList.remove('perfect', 'early', 'missed');
  if (color) notePanel.classList.add(color);
}

function setNeedle(cents: number): void {
  needle.style.left = `${Math.max(0, Math.min(100, 50 + cents))}%`;
}

function drawScale(): void {
  scaleRow.replaceChildren(...scale().map((pc) => el('span', { 'data-pc': String(pc) }, nameOf(pc))));
}

/** Lights the scale note with this pitch class, or none. */
function lightScale(pc: number | null): void {
  for (const chip of scaleRow.children) chip.classList.toggle('on', chip.getAttribute('data-pc') === String(pc));
}

function showIdle(): void {
  say('–', mic ? 'Listening…' : view === 'free' ? 'Press Start, then sing' : 'Press Start, then listen');
  setNeedle(0);
  lightScale(null);
}

function updateControls(): void {
  const on = mic !== null;
  startButton.textContent = on ? 'Stop' : view === 'free' ? 'Start listening' : view === 'song' ? 'Start singing' : 'Start practice';
  startButton.classList.toggle('primary', !on);
  startButton.classList.toggle('danger', on);
  panel.classList.toggle('sing-on', on);
  resetButton.hidden = view !== 'free';
  againButton.hidden = skipButton.hidden = view === 'free' || !on || (view === 'song' && !songs.lineByLine);
  startButton.disabled = view === 'song' && !songs.ready;
}

function drawGraph(): void {
  const g = graph.getContext('2d');
  if (!g) return;
  const ratio = devicePixelRatio || 1;
  const w = graph.clientWidth;
  const h = graph.clientHeight;
  graph.width = w * ratio;
  graph.height = h * ratio;
  g.scale(ratio, ratio);
  const css = getComputedStyle(document.documentElement);
  const color = (name: string): string => css.getPropertyValue(`--${name}`).trim();
  if (songs.draw(g, w, h, color)) return;
  if (round) center = round.target;
  if (phrases) {
    const midis = phrases.notes.map((n) => n.midi);
    center = (Math.min(...midis) + Math.max(...midis)) / 2;
  }
  const y = (midi: number): number => h / 2 - ((midi - center) * h) / 16;
  const x = (i: number): number => 32 + (i * (w - 34)) / TRACE_LENGTH;

  drawNoteLines(g, w, h, y, scale(), color, nameOf, round?.target);

  if (phrases) {
    const { notes, phase, at } = phrases;
    const t = performance.now() - at;
    const still = phase === 'done';
    drawHighway(g, w, h, y, color, {
      bars: notes.map((n, i): Bar => {
        const judged = still || (phase === 'sing' && (isHit(n) || isPast(i, t)));
        const state = !judged ? 'ahead' : isHit(n) ? 'hit' : 'missed';
        return { start: i * BEAT_MS, length: NOTE_MS, midi: n.midi, label: nameOf(n.midi), state };
      }),
      trace: phrases.trace,
      t: still ? null : t,
      from: still ? -200 : t - 1.1 * BEAT_MS,
      to: still ? PHRASE_MS : t + 3.1 * BEAT_MS,
      playing: phase === 'listen',
    });
    return;
  }

  g.lineWidth = 4;
  g.lineCap = 'round';
  for (let i = 1; i < trace.length; i++) {
    const a = trace[i - 1];
    const b = trace[i];
    if (!a || !b) continue;
    g.strokeStyle = color(b.verdict ?? 'muted');
    g.beginPath();
    g.moveTo(x(i - 1), y(a.midi));
    g.lineTo(x(i), y(b.midi));
    g.stroke();
  }
}

function resetScore(): void {
  score = { heard: 0, inKey: 0, good: 0 };
  trace = [];
  track = makeTracker();
  scoreText.textContent = view === 'free' ? 'No singing heard yet.' : '';
  drawGraph();
}

// ---------- Free singing ----------

/** Judges a held note against the key and shows it. */
function judge(r: Reading): Verdict {
  const pc = pitchClass(r.note);
  const belongs = scale().includes(pc);
  const onPitch = Math.abs(r.cents) <= TOLERANCE;
  const verdict: Verdict = !belongs ? 'missed' : onPitch ? 'perfect' : 'early';
  const side = r.cents > 0 ? 'sharp' : 'flat';
  say(
    nameOf(r.note),
    !belongs ? 'Out of key' : onPitch ? 'In key, on pitch' : `In key, but ${side}`,
    r.cents ? `${Math.abs(r.cents)} cents ${side}` : 'Dead center',
    verdict,
  );
  setNeedle(r.cents);
  lightScale(pc);
  score.heard++;
  if (belongs) score.inKey++;
  if (belongs && onPitch) score.good++;
  const percent = (n: number): number => Math.round((n / score.heard) * 100);
  scoreText.textContent = `In key ${percent(score.inKey)}% of the time. In key and on pitch ${percent(score.good)}%.`;
  return verdict;
}

function freeTick(now: number, hz: number | null): void {
  const r = track(hz, now);
  if (!r) {
    trace.push(null);
    if (now - lastHeard > 900) showIdle();
    return;
  }
  lastHeard = now;
  trace.push({ midi: r.midi, verdict: r.steady ? judge(r) : null });
  // Follow the voice: jump for a leap, drift otherwise.
  if (Math.abs(r.midi - center) > 6) center = r.midi;
  else center += (r.midi - center) * 0.02;
}

// ---------- Practice notes ----------

function startRound(): void {
  const notes = buildRound(scale(), Number(voiceSelect.value), ROUND);
  round = { notes, index: 0, target: notes[0], results: [], phase: 'play', until: 0, left: LIMIT_MS, held: 0, errors: [] };
  playNote(round);
}

/** Plays the current note, then waits for it to be sung. */
function playNote(r: Round): void {
  if (!mic) return;
  r.phase = 'play';
  r.until = performance.now() + PLAY_MS;
  r.held = 0;
  holdFill.style.width = '0';
  trace = [];
  stopTones();
  playTone(mic.ctx, r.target, 1400);
  say(nameOf(r.target), 'Listen…');
  setNeedle(0);
  lightScale(pitchClass(r.target));
  scoreText.textContent = `Note ${r.index + 1} of ${ROUND}. ${r.results.filter((x) => x.ok).length} matched so far.`;
}

function nextNote(r: Round): void {
  r.index++;
  if (r.index >= ROUND) {
    finishRound(r);
    return;
  }
  r.target = r.notes[r.index];
  r.errors = [];
  r.left = LIMIT_MS;
  playNote(r);
}

const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

function endNote(r: Round, ok: boolean, message: string): void {
  stopTones();
  r.results.push({ pc: pitchClass(r.target), ok, cents: r.errors.length ? Math.round(mean(r.errors) * 100) : null });
  r.phase = 'gap';
  r.until = performance.now() + GAP_MS;
  say(nameOf(r.target), message, '', ok ? 'perfect' : 'early');
}

/** Whether the singer leans sharp or flat, from distances in cents. */
function tendency(cents: readonly number[]): string {
  if (!cents.length) return '';
  const average = Math.round(mean(cents));
  if (Math.abs(average) < 8) return 'You land close to center.';
  return `You tend to land ${average > 0 ? 'sharp' : 'flat'}, by about ${Math.abs(average)} cents.`;
}

function finishRound(r: Round): void {
  const matched = r.results.filter((x) => x.ok).length;
  const cents = r.results.flatMap((x) => (x.cents === null ? [] : [x.cents]));
  const missed = [...new Set(r.results.filter((x) => !x.ok).map((x) => nameOf(x.pc)))];
  stop();
  say(`${matched}/${ROUND}`, matched === ROUND ? 'Perfect round!' : 'Round done', tendency(cents), matched >= 7 ? 'perfect' : 'early');
  scoreText.textContent = missed.length ? `Work on: ${missed.join(', ')}.` : 'You matched every note.';
}

function practiceTick(r: Round, now: number, dt: number, hz: number | null): void {
  if (r.phase === 'play') {
    if (now < r.until) return;
    r.phase = 'sing';
    track = makeTracker();
    say(nameOf(r.target), 'Your turn, sing it');
    return;
  }
  if (r.phase === 'gap') {
    if (now >= r.until) nextNote(r);
    return;
  }
  r.left -= dt;
  const reading = track(hz, now);
  if (reading) {
    const off = octaveFree(reading.midi, r.target);
    const cents = Math.round(off * 100);
    const near = Math.abs(cents) <= 100;
    const ok = Math.abs(cents) <= TOLERANCE;
    const verdict: Verdict = ok ? 'perfect' : near ? 'early' : 'missed';
    trace.push({ midi: r.target + off, verdict });
    if (reading.steady && near) r.errors.push(off);
    r.held = Math.max(0, r.held + (ok ? dt : -dt));
    setNeedle(cents);
    const way = cents > 0 ? 'lower' : 'higher';
    say(
      nameOf(r.target),
      ok ? 'Hold it…' : near ? `A touch ${way}` : `Go ${way}`,
      ok ? '' : `You’re on ${nameOf(Math.round(reading.midi))}`,
      verdict,
    );
  } else {
    trace.push(null);
    r.held = Math.max(0, r.held - dt);
  }
  holdFill.style.width = `${Math.min(100, (r.held / HOLD_MS) * 100)}%`;
  if (r.held >= HOLD_MS) endNote(r, true, 'Got it!');
  else if (r.left <= 0) endNote(r, false, 'Moving on');
}

// ---------- Five notes ----------

function startPhrases(): void {
  phrases = { index: 0, notes: [], phase: 'listen', at: 0, trace: [], hits: 0, total: 0, errors: [] };
  newNotes(phrases);
}

function newNotes(p: PhraseRound): void {
  p.notes = newPhrase(buildPhrase(scale(), Number(voiceSelect.value), PHRASE_NOTES));
  playPhrase(p);
}

/** Plays the current phrase; singing it follows. */
function playPhrase(p: PhraseRound): void {
  if (!mic) return;
  const { ctx } = mic;
  stopTones();
  p.phase = 'listen';
  p.at = performance.now() + LISTEN_LEAD_MS;
  p.trace = [];
  p.notes.forEach((n) => (n.onPitchMs = 0));
  p.notes.forEach((n, i) => playTone(ctx, n.midi, NOTE_MS, LISTEN_LEAD_MS + i * BEAT_MS));
  setNeedle(0);
  scoreText.textContent = `Phrase ${p.index + 1} of ${PHRASES}.${p.total ? ` ${p.hits} of ${p.total} notes hit so far.` : ''}`;
}

/** Shows the note at time `t` big, with the one after it underneath. */
function showPhraseNote(p: PhraseRound, t: number, message: string, color: Verdict | null = null): void {
  const i = noteIndexAt(t);
  const next = p.notes[i + 1];
  say(nameOf(p.notes[i].midi), message, next ? `Next: ${nameOf(next.midi)}` : 'Last note', color);
  lightScale(pitchClass(p.notes[i].midi));
}

function phraseTick(p: PhraseRound, now: number, dt: number, hz: number | null): void {
  if (p.phase === 'done') {
    if (now < p.at) return;
    p.index++;
    if (p.index >= PHRASES) finishPhrases(p);
    else newNotes(p);
    return;
  }
  const t = now - p.at;
  if (p.phase === 'listen') {
    showPhraseNote(p, t, 'Listen…');
    if (t < PHRASE_MS) return;
    p.phase = 'sing';
    p.at = now + SING_LEAD_MS;
    track = makeTracker();
    return;
  }
  const reading = track(hz, now);
  const sungAt = t - READING_LAG_MS;
  if (sungAt >= PHRASE_MS) {
    endPhrase(p, now);
    return;
  }
  if (!reading) {
    p.trace.push(null);
    setNeedle(0);
    showPhraseNote(p, t, t < 0 ? `Your turn in ${Math.ceil(-t / 1000)}…` : 'Sing!');
    return;
  }
  const note = p.notes[noteIndexAt(sungAt)];
  const off = octaveFree(reading.midi, note.midi);
  const cents = Math.round(off * 100);
  const near = Math.abs(cents) <= 100;
  const ok = Math.abs(cents) <= TOLERANCE;
  const verdict: Verdict = ok ? 'perfect' : near ? 'early' : 'missed';
  p.trace.push({ t: sungAt, midi: note.midi + off, color: verdict });
  setNeedle(cents);
  if (sungAt < 0) {
    showPhraseNote(p, t, `Your turn in ${Math.max(1, Math.ceil(-t / 1000))}…`);
    return;
  }
  if (ok) note.onPitchMs += dt;
  if (reading.steady && near) p.errors.push(off);
  showPhraseNote(p, sungAt, ok ? 'On pitch' : cents > 0 ? 'Go lower' : 'Go higher', verdict);
}

/** Shows how the phrase went; in a skipped phrase the notes not hit yet count as missed. */
function endPhrase(p: PhraseRound, now: number, skipped = false): void {
  stopTones();
  const hits = p.notes.filter(isHit).length;
  p.hits += hits;
  p.total += PHRASE_NOTES;
  p.phase = 'done';
  p.at = now + (skipped ? GAP_MS : PHRASE_GAP_MS);
  const missed = p.notes.filter((n) => !isHit(n)).map((n) => nameOf(n.midi));
  say(
    `${hits}/${PHRASE_NOTES}`,
    skipped ? 'Skipped' : hits === PHRASE_NOTES ? 'All five!' : 'Phrase done',
    skipped || !missed.length ? '' : `Missed: ${missed.join(', ')}`,
    hits >= 4 ? 'perfect' : 'early',
  );
  lightScale(null);
}

function finishPhrases(p: PhraseRound): void {
  stop();
  const { hits, total } = p;
  say(
    `${hits}/${total}`,
    hits === total ? 'Perfect round!' : 'Round done',
    tendency(p.errors.map((e) => e * 100)),
    hits >= total * 0.7 ? 'perfect' : 'early',
  );
  scoreText.textContent = `You hit ${hits} of ${total} notes in ${PHRASES} phrases.`;
}

// ---------- Microphone ----------

function tick(now: number): void {
  if (!mic) return;
  requestAnimationFrame(tick);
  if (now - lastTick < (view === 'song' ? SONG_TICK_MS : TICK_MS)) return;
  const dt = Math.min(200, now - lastTick);
  lastTick = now;
  mic.analyser.getFloatTimeDomainData(mic.buf);
  const hz = detectPitch(mic.buf, mic.ctx.sampleRate);
  if (round) practiceTick(round, now, dt, hz);
  else if (phrases) phraseTick(phrases, now, dt, hz);
  else if (view === 'song') songs.tick(now, dt, hz);
  else freeTick(now, hz);
  if (!mic) return; // the round just ended; its last graph stays
  trace = trace.slice(-TRACE_LENGTH);
  drawGraph();
}

function micError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'The microphone is blocked. Allow it in your browser, then press Start again.';
  if (name === 'NotFoundError') return 'No microphone was found. Plug one in and try again.';
  if (name === 'NotReadableError') return 'The microphone couldn’t be opened. Another app may be using it.';
  return 'This browser won’t give the page a microphone. Try Chrome, Edge or Safari.';
}

async function start(): Promise<void> {
  errorText.textContent = '';
  startButton.disabled = true;
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  try {
    // Voice processing would bend the pitch, so it's off.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    ctx = new AudioContext();
    await ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    mic = { ctx, stream, analyser, buf: new Float32Array(analyser.fftSize) };
    // Fires when the mic is unplugged or its permission is withdrawn, not on our own stop.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (mic?.stream !== stream) return;
      stop();
      errorText.textContent = 'The microphone was disconnected. Check it, then press Start again.';
    });
    keepAwake(true);
    updateControls();
    showIdle();
    lastTick = performance.now();
    if (view === 'practice') startRound();
    else if (view === 'phrase') startPhrases();
    else if (view === 'song') songs.start(ctx);
    requestAnimationFrame(tick);
  } catch (err) {
    stream?.getTracks().forEach((t) => t.stop());
    void ctx?.close();
    errorText.textContent = micError(err);
  }
  updateControls();
}

function stop(): void {
  if (!mic) return;
  const { ctx, stream } = mic;
  mic = null;
  round = null;
  phrases = null;
  stopTones();
  songs.stop();
  stream.getTracks().forEach((t) => t.stop());
  void ctx.close();
  keepAwake(false);
  holdFill.style.width = '0';
  updateControls();
  showIdle();
}

// ---------- Events ----------

function showView(next: View): void {
  stop();
  view = next;
  for (const [id, button] of tabButtons) {
    button.setAttribute('aria-selected', String(id === view));
    button.tabIndex = id === view ? 0 : -1;
  }
  panel.setAttribute('aria-labelledby', `tab-${view}`);
  keySetup.hidden = notePanel.hidden = view === 'song';
  songs.setup.hidden = songs.panel.hidden = view !== 'song';
  voiceField.hidden = view === 'free';
  holdBar.hidden = view !== 'practice';
  panel.classList.toggle('sing-phrase', view === 'phrase' || view === 'song');
  hint.textContent = HINTS[view];
  errorText.textContent = '';
  updateControls();
  resetScore();
  showIdle();
  songs.showIdle();
}

startButton.addEventListener('click', () => {
  if (mic) stop();
  else void start();
});
resetButton.addEventListener('click', resetScore);
againButton.addEventListener('click', () => {
  if (round?.phase === 'sing') playNote(round);
  if (phrases?.phase === 'sing') playPhrase(phrases);
  songs.repeat();
});
skipButton.addEventListener('click', () => {
  if (round && round.phase !== 'gap') endNote(round, false, 'Skipped');
  if (phrases && phrases.phase !== 'done') endPhrase(phrases, performance.now(), true);
  songs.skip();
});
for (const select of [keySelect, modeSelect]) {
  select.addEventListener('change', () => {
    savePrefs();
    drawScale();
    resetScore();
    if (round) startRound();
    else if (phrases) startPhrases();
    else showIdle();
  });
}
voiceSelect.addEventListener('change', () => {
  savePrefs();
  if (round) startRound();
  else if (phrases) startPhrases();
});
window.addEventListener('resize', drawGraph);
window.addEventListener('pagehide', stop);

loadPrefs();
drawScale();
showView('free');
songs.init();
