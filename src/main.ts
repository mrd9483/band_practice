import './style.css';
import { KitSession, type HitEvent, type SessionConfig, type Voice } from './engine';
import { compareKick, isAccented, type SessionTrace, type TraceHit } from './analysis';
import { checkEvery, Coach } from './coach';
import { CloudSync, mergeHistories, type SignInProvider, type SyncState } from './cloud/sync';
import {
  addHistoryEntry,
  compareKey,
  entryGrade,
  makeHistoryEntry,
  MAX_HISTORY,
  sameSettings,
  withCentred,
  type HistoryEntry,
} from './history';
import { groupKey, personalBests, sessionGroups, tempoLadder } from './progress';
import { describePattern } from './notation/describe';
import { dominantKind, loadOffsets, type AppliedOffset, type InputOffsets } from './calibration';
import { formatAppliedOffset, formatClock } from './format';
import { attachKeyboard, attachTapButton, DRUM_LABEL, drumsFor, hitCounts, INPUT_KINDS, INPUT_LABEL, type InputKind } from './input';
import { buildClickPlan, FADE_MEASURES, Metronome, RETURN_MEASURES, returnMeasureFor } from './metronome';
import {
  COUNT_IN_OPTIONS,
  LENGTH_OPTIONS,
  loadCountIn,
  DEFAULT_PAD_NOTES,
  loadDropOut,
  loadInput,
  loadInputCardHidden,
  loadPadNotes,
  loadLength,
  loadMetronome,
  loadTriggerEnabled,
  loadVoice,
  measuresForSeconds,
  saveCountIn,
  saveDropOut,
  saveInput,
  saveInputCardHidden,
  savePadNotes,
  saveLength,
  saveMetronome,
  saveTriggerEnabled,
  saveVoice,
  type LearnedPad,
} from './prefs';
import { isVoiceId, VOICES } from './sounds';
import { ALL_INPUTS, MidiHitSource, type MidiStatus } from './midi';
import { clearHistory, loadConfig, loadHistory, readKey, saveConfig, saveHistory, writeKey } from './storage';
import { CalibrationPanel } from './ui/calibrationPanel';
import { ConfigForm } from './ui/configForm';
import { el } from './ui/dom';
import { entryKey, renderHistory } from './ui/historyTable';
import { renderBests, renderLadder } from './ui/progressViews';
import { LiveView, type LiveCounts } from './ui/live';
import { renderHistoryResults, renderResultSummary } from './ui/results';
import { SavedPatterns } from './ui/savedPatterns';
import { brand, icon } from './ui/topbar';
import { TriggerPanel } from './ui/triggerPanel';
import { PatternStore } from './patternStore';
import { patternNames } from './patterns';
import { isAndroid } from './trigger/transport';
import { keepAwake } from './wakeLock';

// ---------- Controls ----------

const app = document.getElementById('app');
if (!app) throw new Error('#app missing');

const GEAR_SVG =
  '<svg viewBox="0 0 20 20" width="18" height="18"><path fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linejoin="round" d="M8.6 2h2.8l.4 2.2 1.6.9 2.1-.8 1.4 2.4-1.7 1.5v1.6l1.7 1.5-1.4 2.4-2.1-.8-1.6.9-.4 2.2H8.6' +
  'l-.4-2.2-1.6-.9-2.1.8-1.4-2.4 1.7-1.5V8.2L3.1 6.7l1.4-2.4 2.1.8 1.6-.9Z"/>' +
  '<circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const CLOSE_SVG =
  '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round"/></svg>';

function closeButton(label: string): HTMLButtonElement {
  const button = el('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label });
  button.append(icon(CLOSE_SVG));
  return button;
}

// Input: what the player plays with. Until chosen: the trigger box on a phone, a MIDI kit on a computer.
let input: InputKind = loadInput() ?? (isAndroid() ? 'trigger' : 'midi');
const inputButtons = new Map<InputKind, HTMLButtonElement>();
const inputHint = el('p', { class: 'hint' });

// Input (MIDI) setup
const midiMessage = el('p', { class: 'midi-message' });
const midiSelect = el('select', { 'aria-label': 'MIDI input' });
midiSelect.disabled = true;
/** MIDI note numbers per learnable pad: learned, or the defaults (General MIDI and common e-kit notes). */
const padNotes: Record<LearnedPad, number[]> = { hihat: loadPadNotes('hihat'), kick: loadPadNotes('kick') };
const PAD_NAME: Record<LearnedPad, string> = { hihat: 'Hi-hat', kick: 'Kick pedal' };
const padNoteText: Record<LearnedPad, HTMLSpanElement> = {
  hihat: el('span', { class: 'pad-note' }),
  kick: el('span', { class: 'pad-note' }),
};
const learnButtons: Record<LearnedPad, HTMLButtonElement> = {
  hihat: el('button', { type: 'button' }, 'Learn'),
  kick: el('button', { type: 'button' }, 'Learn'),
};
const padValue = el('strong', {}, '');
const padLabel = el('span', {}, 'Hit a pad or tap here');
const inputPad = el('div', { class: 'input-pad', 'aria-live': 'polite' }, padValue, padLabel);

// Input (piezo trigger box) setup
/** True while the trigger box is connected. */
let triggerOn = false;
const trigger = new TriggerPanel({
  onHit: handleHit,
  onChange: (on) => {
    triggerOn = on;
    updateSetupSummary();
  },
  saveEnabled: saveTriggerEnabled,
});

// Session options (Set up)
const metronomeToggle = el('input', { type: 'checkbox' });
metronomeToggle.checked = loadMetronome();
const countInSelect = el('select', { 'aria-label': 'Count-in' });
countInSelect.append(
  ...COUNT_IN_OPTIONS.map((n) =>
    el('option', { value: String(n) }, n === 0 ? 'Off' : `${n} measure${n === 1 ? '' : 's'}`),
  ),
);
countInSelect.value = String(loadCountIn());
const soundSelect = el('select', { 'aria-label': 'Metronome sound' });
soundSelect.append(...VOICES.map((v) => el('option', { value: v.id }, v.label)));
soundSelect.value = loadVoice();
const lengthSelect = el('select', { 'aria-label': 'Session length' });
lengthSelect.append(...LENGTH_OPTIONS.map((o) => el('option', { value: String(o.seconds) }, o.label)));
lengthSelect.value = String(loadLength());
const dropOutToggle = el('input', { type: 'checkbox' });
dropOutToggle.checked = loadDropOut();

// Play
const playButton = el('button', { type: 'button', class: 'play-button primary' }, 'Start');
const setupSummary = el('p', { class: 'setup-summary' });
const playError = el('p', { class: 'form-error' });
const tapButton = el('button', { type: 'button', class: 'tap' }, 'TAP');
const playKeys = el('p', { class: 'hint play-keys' });
const live = new LiveView();
const playResult = el('section', { class: 'play-result', hidden: '' });

// Progress
const resultsBody = el('div');
const resultsSection = el('section', { class: 'card session-detail', hidden: '' });
const historyBody = el('div');
/** 'all', 'same' (current settings), or a pattern + tempo group key. */
const showSelect = el('select', { 'aria-label': 'Sessions to show' });
const bestsBody = el('div');
const ladderBody = el('div');
const LADDER_KEY = 'metro-practice.ladder-threshold.v1';
const ladderThreshold = el('input', { type: 'number', min: '50', max: '100', step: '1', 'aria-label': 'Share of measures held for the tempo ladder, in %' });
ladderThreshold.value = readKey(LADDER_KEY) ?? '90';

// Settings
const accountStatus = el('p', { class: 'account-status', role: 'status' });
const retryButton = el('button', { type: 'button' }, 'Try again');
const signInButtons: Record<SignInProvider, HTMLButtonElement> = {
  google: el('button', { type: 'button', class: 'primary' }, 'Sign in with Google'),
  github: el('button', { type: 'button', class: 'primary' }, 'Sign in with GitHub'),
};
const signOutButton = el('button', { type: 'button' }, 'Sign out');
const deleteAllButton = el('button', { type: 'button', class: 'danger' }, 'Delete all sessions');

let config: SessionConfig = loadConfig();
let configError: string | null = null;
const form = new ConfigForm(config, (next, error) => {
  config = next;
  configError = error;
  if (!error) saveConfig(next);
  savedPatterns.render();
  updateControls();
  updateSetupSummary();
  if (showSelect.value === 'same') showHistory();
});

let offsets: InputOffsets = loadOffsets();
const calibration = new CalibrationPanel(offsets, {
  startAudio,
  onOffsetsChange: (next) => {
    offsets = next;
  },
  onRunningChange: () => updateControls(),
});

// ---------- Layout ----------

type TabId = 'setup' | 'play' | 'progress';
const TAB_KEY = 'metro-practice.tab.v1';
const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'setup', label: 'Set up' },
  { id: 'play', label: 'Play' },
  { id: 'progress', label: 'Progress' },
];
const tabList = el('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Sections' });
const tabButtons = new Map<TabId, HTMLButtonElement>();
const panels = new Map<TabId, HTMLElement>();
for (const { id, label } of TABS) {
  const button = el('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `panel-${id}` }, label);
  button.addEventListener('click', () => showTab(id));
  tabButtons.set(id, button);
  tabList.append(button);
}
tabList.addEventListener('keydown', (ev) => {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  const i = TABS.findIndex((t) => t.id === currentTab);
  const next = TABS[(i + (ev.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id;
  showTab(next);
  tabButtons.get(next)?.focus();
});

/** Always in the top bar: "Sign in" when signed out, else who is signed in and whether everything is saved. */
const accountButton = el('button', { type: 'button', class: 'account-button' });
const settingsButton = el('button', { type: 'button', class: 'settings-button' }, icon(GEAR_SVG), el('span', {}, 'Settings'));

const inputSwitch = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Input' });
for (const kind of ['trigger', 'midi', 'keyboard'] as const) {
  const button = el('button', { type: 'button' }, INPUT_LABEL[kind]);
  button.addEventListener('click', () => chooseInput(kind));
  inputButtons.set(kind, button);
  inputSwitch.append(button);
}
/** The chosen input's own setup; the others are hidden. */
const inputSetup: Partial<Record<InputKind, HTMLElement>> = {
  trigger: trigger.element,
  midi: el(
    'div',
    { class: 'midi-setup' },
    el('label', { class: 'field' }, el('span', {}, 'MIDI device'), midiSelect),
    midiMessage,
    ...(['hihat', 'kick'] as const).map((pad) => el('div', { class: 'row pad-learn' }, padNoteText[pad], learnButtons[pad])),
  ),
};
const inputDone = el('button', { type: 'button', class: 'primary' }, 'Done, and don’t show again');
const inputCard = el(
  'section',
  { class: 'card input-card' },
  el('div', { class: 'input-main' }, el('h2', {}, 'Input'), inputSwitch, inputHint, ...Object.values(inputSetup), el('div', { class: 'row input-done' }, inputDone)),
  inputPad,
);
inputCard.hidden = loadInputCardHidden();
/** In Settings: the input in use, and the way back to its card. */
const inputSummary = el('p', { class: 'hint' });
const changeInputButton = el('button', { type: 'button' }, 'Change or connect input');

const settingsDialog = el('dialog', { class: 'settings', 'aria-labelledby': 'settings-title' });
const settingsClose = closeButton('Close settings');
const accountSection = el(
  'section',
  {},
  el('h3', {}, 'Account'),
  accountStatus,
  el('div', { class: 'row' }, ...Object.values(signInButtons), retryButton, signOutButton),
);
settingsDialog.append(
  el(
    'div',
    { class: 'settings-body' },
    el('div', { class: 'settings-head' }, el('h2', { id: 'settings-title' }, 'Settings'), settingsClose),
    accountSection,
    el('section', {}, el('h3', {}, 'Input'), inputSummary, el('div', { class: 'row' }, changeInputButton)),
    el('section', {}, el('h3', {}, 'Latency calibration'), calibration.element),
    el(
      'section',
      {},
      el('h3', {}, 'Your data'),
      el('p', { class: 'hint' }, 'Remove every saved session. To remove one, use its delete button in Progress.'),
      el('div', { class: 'row' }, deleteAllButton),
    ),
  ),
);

const goPlayButton = el('button', { type: 'button', class: 'primary' }, 'Go play →');
/** Holds the saved patterns once their store (which needs cloud sync) exists. */
const savedSlot = el('div');

const editSetupButton = el('button', { type: 'button', class: 'ghost' }, 'Change');
const closeResultsButton = closeButton('Close session');
resultsSection.append(closeResultsButton, resultsBody);

const panel = (id: TabId, ...children: HTMLElement[]): HTMLElement => {
  const node = el('div', { class: `panel panel-${id}`, role: 'tabpanel', id: `panel-${id}`, 'aria-labelledby': `tab-${id}` }, ...children);
  panels.set(id, node);
  return node;
};

/** Logo and the links to the app's other pages. */
const pageLinks = brand('drums');

app.append(
  el(
    'header',
    { class: 'topbar' },
    pageLinks,
    tabList,
    el('div', { class: 'topbar-actions' }, accountButton, settingsButton),
  ),
  panel(
    'setup',
    inputCard,
    form.error,
    el(
      'div',
      { class: 'setup-grid' },
      el('section', { class: 'card setup-pattern' }, el('h2', {}, 'Pattern'), form.editor, savedSlot),
      el(
        'div',
        { class: 'setup-side' },
        el('section', { class: 'card' }, el('h2', {}, 'Tempo & timing'), form.fields),
        el(
          'section',
          { class: 'card' },
          el('h2', {}, 'Metronome & length'),
          el('label', { class: 'check' }, metronomeToggle, ' Click along while I play'),
          el(
            'div',
            { class: 'fields' },
            el('label', { class: 'field' }, el('span', {}, 'Sound'), soundSelect),
            el('label', { class: 'field' }, el('span', {}, 'Count-in'), countInSelect),
            el('label', { class: 'field wide' }, el('span', {}, 'Length'), lengthSelect),
          ),
          el(
            'label',
            { class: 'check', title: `Clicks thin out, stop at halfway, and come back for the last ${RETURN_MEASURES} measures.` },
            dropOutToggle,
            ' Fade the metronome out at halfway',
          ),
          el(
            'p',
            { class: 'hint' },
            'With count-in off, your first hit sets the grid. Fading needs the metronome on and a fixed length.',
          ),
        ),
      ),
    ),
    el('div', { class: 'setup-footer' }, goPlayButton),
  ),
  panel(
    'play',
    el('div', { class: 'play-head' }, setupSummary, editSetupButton),
    form.preview,
    playError,
    el('div', { class: 'play-actions' }, playButton),
    playResult,
    el('section', { class: 'play-live' }, live.element),
    tapButton,
    playKeys,
  ),
  panel(
    'progress',
    resultsSection,
    el(
      'section',
      { class: 'card' },
      el('div', { class: 'row spread' }, el('h2', {}, 'History'), el('label', { class: 'field inline' }, el('span', {}, 'Show'), showSelect)),
      historyBody,
    ),
    el(
      'div',
      { class: 'progress-grid' },
      el(
        'section',
        { class: 'card' },
        el('h2', {}, 'Personal bests'),
        el('p', { class: 'hint' }, 'Per pattern and tempo, from completed sessions of at least 16 notes.'),
        bestsBody,
      ),
      el(
        'section',
        { class: 'card' },
        el(
          'div',
          { class: 'row spread' },
          el('h2', {}, 'Tempo ladder'),
          el('label', { class: 'field inline' }, el('span', {}, 'Held at least'), ladderThreshold, el('span', {}, '% of measures')),
        ),
        ladderBody,
      ),
    ),
  ),
  settingsDialog,
);

// ---------- Tabs, input test, settings ----------

const storedTab = readKey(TAB_KEY);
let currentTab: TabId = TABS.some((t) => t.id === storedTab) ? (storedTab as TabId) : 'setup';

function showTab(id: TabId): void {
  currentTab = id;
  writeKey(TAB_KEY, id);
  for (const [tab, button] of tabButtons) {
    button.setAttribute('aria-selected', String(tab === id));
    button.tabIndex = tab === id ? 0 : -1;
  }
  for (const [tab, node] of panels) node.hidden = tab !== id;
}
showTab(currentTab);

let padTimer: number | undefined;
/** Lights the input-setup pad for a hit, with its velocity for MIDI. */
function showInputTest(kind: InputKind, voice: Voice, velocity?: number): void {
  padValue.textContent = kind === 'keyboard' ? '␣' : String(velocity ?? '');
  const what = { snare: 'Snare', hihat: 'Hi-hat', kick: 'Kick' }[voice];
  padLabel.textContent =
    kind === input
      ? { midi: `${what} · velocity`, trigger: 'Trigger · intensity', keyboard: 'Tap' }[kind]
      : `${INPUT_LABEL[kind]} (not selected)`;
  inputPad.classList.remove('hit');
  void inputPad.offsetWidth; // restart the pulse
  inputPad.classList.add('hit', 'heard');
  window.clearTimeout(padTimer);
  padTimer = window.setTimeout(() => inputPad.classList.remove('heard'), 1500);
}

settingsButton.addEventListener('click', () => settingsDialog.showModal());
settingsClose.addEventListener('click', () => settingsDialog.close());
// A click on the backdrop lands on the dialog itself, outside its body.
settingsDialog.addEventListener('click', (ev) => {
  if (ev.target === settingsDialog) settingsDialog.close();
});
settingsDialog.addEventListener('close', () => calibration.reset());
inputDone.addEventListener('click', () => {
  cancelPadLearn();
  saveInputCardHidden();
  inputCard.hidden = true;
});
changeInputButton.addEventListener('click', () => {
  settingsDialog.close();
  inputCard.hidden = false;
  showTab('setup');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
goPlayButton.addEventListener('click', () => {
  if (configError === null && !savedPatterns.ensureSaved()) return;
  showTab('play');
});
editSetupButton.addEventListener('click', () => showTab('setup'));

/** One-line description of what Start will play. */
function updateSetupSummary(): void {
  const length = LENGTH_OPTIONS.find((o) => String(o.seconds) === lengthSelect.value);
  const countIn = Number(countInSelect.value);
  const fades = metronomeToggle.checked && dropOutToggle.checked && lengthSelect.value !== '0';
  const drum = DRUM_LABEL[form.drum];
  playKeys.classList.remove('warn');
  playKeys.textContent = {
    keyboard: 'Press Space or tap the pad to play.',
    trigger: triggerOn ? 'Play on your trigger box.' : 'The trigger box isn’t connected. Connect it in Settings, under Input.',
    midi: `Play the ${{ hihat: 'hi-hat', snare: 'snare', kick: 'kick pedal' }[form.drum]} on your MIDI kit.`,
  }[input];
  if (input === 'midi') playKeys.textContent += ' Other drums on the staff are a guide and aren’t scored.';
  const parts = [
    savedPatterns.currentName ?? 'Unsaved pattern',
    drum,
    INPUT_LABEL[input],
    `${config.bpm} BPM`,
    `${config.beatsPerMeasure}/4${config.measures ? `, ${config.measures} measures` : ''}`,
    length && length.seconds !== 0 ? length.label : 'until you stop',
    countIn === 0 ? 'no count-in' : `${countIn}-bar count-in`,
    metronomeToggle.checked
      ? `${soundSelect.selectedOptions[0]?.textContent ?? ''} metronome${fades ? ', fades at halfway' : ''}`
      : 'no metronome',
  ];
  setupSummary.replaceChildren(el('strong', {}, parts[0]), ...parts.slice(1).map((p) => ` · ${p}`));
}

// ---------- History ----------

let history: HistoryEntry[] = loadHistory();
/** Session shown in the Progress detail card, if any. */
let openEntry: HistoryEntry | null = null;
/** Session that just ended, opened by the Play scorecard's "Full analysis". */
let lastEntry: HistoryEntry | null = null;

const sync = new CloudSync(showSyncState, (cloud) => {
  history = mergeHistories(cloud, history);
  saveHistory(history.slice(0, MAX_HISTORY));
  showHistory();
  void patternStore.refresh();
  void fillCentred();
});
/** Sessions looked up by fillCentred on this page, whether or not that worked. */
const lookedUp = new Set<string>();

/**
 * Sessions uploaded before 6.2 were saved without centred results, and the cloud list has no
 * per-hit data to work them out from. Fetches each once and keeps the results in this browser.
 */
async function fillCentred(): Promise<void> {
  const ids = history.flatMap((e) => (e.id && !e.trace && !e.centred?.hold && !lookedUp.has(e.id) ? [e.id] : []));
  if (ids.length === 0) return;
  for (const id of ids) lookedUp.add(id);
  const found = new Map<string, HistoryEntry['centred']>();
  for (let i = 0; i < ids.length; i += 5) {
    const batch = await Promise.all(ids.slice(i, i + 5).map((id) => sync.fetchSession(id)));
    for (const full of batch) if (full?.id) found.set(full.id, withCentred(full).centred);
  }
  history = history.map((e) => {
    const centred = e.id && !e.trace ? found.get(e.id) : undefined;
    return centred ? { ...e, centred } : e;
  });
  saveHistory(history.slice(0, MAX_HISTORY));
  showHistory();
}

const patternStore = new PatternStore(sync, () => {
  savedPatterns.render();
  updateControls();
  updateSetupSummary();
  showHistory();
});
const savedPatterns = new SavedPatterns(patternStore, {
  current: () => form.pattern,
  full: () => form.fullPattern,
  matches: (pattern) => form.matches(pattern),
  load: (pattern) => form.loadPattern(pattern),
});
savedSlot.append(savedPatterns.element);

/** Short state for the top bar, and its dot: green = saved, yellow = working, red = needs attention. */
function accountBadge(s: SyncState): { text: string; dot: 'ok' | 'busy' | 'bad' } {
  const unsaved = s.pending ? `${s.pending} not uploaded` : '';
  switch (s.status) {
    case 'synced':
      return { text: 'Signed in', dot: 'ok' };
    case 'syncing':
      return { text: 'Saving…', dot: 'busy' };
    case 'error':
      return { text: unsaved || 'Sync problem', dot: 'bad' };
    default:
      return { text: unsaved || 'Can’t connect', dot: 'bad' };
  }
}

function showSyncState(s: SyncState): void {
  const off = s.status === 'off';
  accountSection.hidden = off;
  accountButton.hidden = off;
  const hideSignIn = s.status === 'checking' || (s.userName !== null && s.status !== 'error');
  for (const button of Object.values(signInButtons)) button.hidden = hideSignIn;
  signOutButton.hidden = s.userName === null;
  retryButton.hidden = s.status !== 'unreachable';
  const waiting = s.pending ? `${s.pending} session${s.pending === 1 ? '' : 's'} waiting to upload` : '';

  const name = s.userName;
  accountButton.classList.toggle('signed-out', name === null && s.status !== 'checking');
  if (name !== null) {
    const { text, dot } = accountBadge(s);
    accountButton.replaceChildren(
      el('span', { class: 'avatar', 'aria-hidden': 'true' }, name.charAt(0).toUpperCase(), el('span', { class: `sync-dot ${dot}` })),
      el('span', { class: 'account-text' }, el('strong', {}, name), el('small', {}, text)),
    );
    accountButton.title = `Signed in as ${name}. ${text}`;
    accountButton.setAttribute('aria-label', accountButton.title);
  } else {
    accountButton.replaceChildren(s.status === 'checking' ? 'Checking sign-in…' : 'Sign in');
    accountButton.title = s.status === 'checking' ? '' : 'You are not signed in. Sessions and patterns stay in this browser.';
    accountButton.removeAttribute('aria-label');
  }
  accountButton.disabled = s.status === 'checking';

  const parts: Record<SyncState['status'], string[]> = {
    off: [],
    checking: ['Checking whether you’re signed in…'],
    'signed-out': ['You’re not signed in. Sign in to keep your sessions and patterns in your account.', waiting],
    syncing: ['Saving to your account…'],
    synced: ['Everything is saved to your account.'],
    unreachable: [`${s.message}.`, waiting, 'It tries again by itself; nothing is lost.'],
    error: [s.message ?? '', waiting],
  };
  const text = parts[s.status].filter(Boolean).map((p) => (/[.…]$/.test(p) ? p : `${p}.`)).join(' ');
  accountStatus.replaceChildren(...(name ? [el('strong', {}, `Signed in as ${name}`), el('br')] : []), text);
}

function signIn(provider: SignInProvider): void {
  sync.signIn(provider).catch((err: unknown) => alert(`Sign-in failed: ${err instanceof Error ? err.message : String(err)}`));
}
showSyncState(sync.current);
signInButtons.google.addEventListener('click', () => signIn('google'));
signInButtons.github.addEventListener('click', () => signIn('github'));
// Signed in or not, the account section at the top of Settings has what's needed.
accountButton.addEventListener('click', () => settingsDialog.showModal());
retryButton.addEventListener('click', () => void sync.retry());
signOutButton.addEventListener('click', () => void sync.signOut());
void sync.start();

/**
 * Fixed session length in measures for the Length select at `cfg`'s tempo, a whole number of
 * times through the pattern; undefined = until I stop.
 */
function lengthMeasuresFor(cfg: SessionConfig): number | undefined {
  const seconds = Number(lengthSelect.value);
  return seconds === 0 ? undefined : measuresForSeconds(seconds, (cfg.beatsPerMeasure * 60000) / cfg.bpm, cfg.measures);
}

/** Rebuilds the Show options (all, current settings, each pattern + tempo), keeping the selection. */
function updateShowOptions(): void {
  const selected = showSelect.value || 'all';
  const groups = sessionGroups(history);
  const names = patternNames(patternStore.patterns, history);
  showSelect.replaceChildren(
    el('option', { value: 'all' }, 'All sessions'),
    el('option', { value: 'same' }, 'Same settings as current'),
    ...groups.map((g) =>
      el(
        'option',
        { value: g.key },
        `${[names.get(g.pattern) ?? [], describePattern(g.pattern)].flat().join(' · ')} @ ${g.bpm} BPM (${g.sessions})`,
      ),
    ),
  );
  showSelect.value = selected === 'all' || selected === 'same' || groups.some((g) => g.key === selected) ? selected : 'all';
}

/** Opens a saved session's results, fetching its per-hit data from the account when this browser lacks it. */
async function openSession(entry: HistoryEntry): Promise<void> {
  const name = entry.patternName ?? patternNames(patternStore.patterns, history).get(entry.pattern);
  openEntry = entry;
  resultsSection.hidden = false;
  resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (entry.trace || !entry.id || !sync.signedIn) {
    resultsBody.replaceChildren(renderHistoryResults(entry, name));
    return;
  }
  resultsBody.replaceChildren(el('p', { class: 'hint' }, 'Loading session…'));
  const full = await sync.fetchSession(entry.id);
  if (openEntry === entry) resultsBody.replaceChildren(renderHistoryResults(full ?? entry, name));
}

function closeSession(): void {
  openEntry = null;
  resultsSection.hidden = true;
  resultsBody.replaceChildren();
}
closeResultsButton.addEventListener('click', closeSession);

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Deletes one session from this browser and, when signed in, from the account. */
/** Keys of the sessions ticked in the history table. */
const selectedSessions = new Set<string>();
let deletingSessions = false;
/** Requests sent at once when deleting several sessions. */
const DELETE_BATCH = 5;

async function deleteSessions(entries: readonly HistoryEntry[]): Promise<void> {
  if (deletingSessions || entries.length === 0) return;
  const where = sync.signedIn ? 'your account and this browser' : 'this browser';
  const question =
    entries.length === 1
      ? `Delete the session from ${dateTime.format(new Date(entries[0].date))}? It is removed from ${where}.`
      : `Delete ${entries.length} sessions? They are removed from ${where}. This cannot be undone.`;
  if (!confirm(question)) return;
  deletingSessions = true;
  historyBody.inert = true;
  const failures: unknown[] = [];
  const removed = new Set<string>();
  for (let i = 0; i < entries.length; i += DELETE_BATCH) {
    await Promise.all(
      entries.slice(i, i + DELETE_BATCH).map(async (e) => {
        try {
          if (e.id) await sync.deleteSession(e.id);
          removed.add(entryKey(e));
        } catch (err) {
          failures.push(err);
        }
      }),
    );
  }
  deletingSessions = false;
  historyBody.inert = false;
  history = history.filter((e) => !removed.has(entryKey(e)));
  saveHistory(history.slice(0, MAX_HISTORY));
  if (openEntry && removed.has(entryKey(openEntry))) closeSession();
  if (lastEntry && removed.has(entryKey(lastEntry))) {
    lastEntry = null;
    playResult.hidden = true;
  }
  showHistory();
  if (failures.length > 0) {
    const [err] = failures;
    const what = entries.length === 1 ? 'the session' : `${failures.length} of ${entries.length} sessions`;
    alert(`Could not delete ${what}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function showProgress(): void {
  const threshold = Math.min(100, Math.max(50, ladderThreshold.valueAsNumber || 90));
  const names = patternNames(patternStore.patterns, history);
  bestsBody.replaceChildren(
    renderBests(personalBests(history), names, (key) => {
      showSelect.value = key;
      showHistory();
      historyBody.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }),
  );
  ladderBody.replaceChildren(renderLadder(tempoLadder(history, threshold), names, threshold));
}

/** History table and progress chart for the chosen sessions, plus bests and the tempo ladder. */
function showHistory(): void {
  updateShowOptions();
  showProgress();
  const show = showSelect.value;
  let shown = history;
  if (show === 'same') {
    const key = compareKey({ ...config, lengthMeasures: lengthMeasuresFor(config) });
    shown = history.filter((e) => sameSettings(e, key));
  } else if (show !== 'all') {
    shown = history.filter((e) => groupKey(e) === show);
  }
  // Only sessions in view stay ticked, so none is deleted unseen.
  const inView = new Set(shown.map(entryKey));
  for (const key of selectedSessions) if (!inView.has(key)) selectedSessions.delete(key);
  historyBody.replaceChildren(
    history.length > 0 && shown.length === 0
      ? el('p', { class: 'hint' }, 'No saved sessions with the current BPM, pattern and length yet.')
      : renderHistory(
          shown,
          patternNames(patternStore.patterns, history),
          (entry) => void openSession(entry),
          selectedSessions,
          (entries) => void deleteSessions(entries),
        ),
  );
}
showHistory();
ladderThreshold.addEventListener('change', () => {
  writeKey(LADDER_KEY, ladderThreshold.value);
  showProgress();
});
deleteAllButton.addEventListener('click', () => {
  if (history.length === 0 && sync.current.pending === 0) return;
  const question = sync.signedIn
    ? 'Delete all sessions from your account and this browser? This cannot be undone.'
    : 'Delete all sessions saved in this browser?';
  if (!confirm(question)) return;
  sync
    .deleteAll()
    .then(() => {
      history = [];
      clearHistory();
      closeSession();
      lastEntry = null;
      playResult.hidden = true;
      showHistory();
    })
    .catch((err: unknown) => alert(`Could not delete: ${err instanceof Error ? err.message : String(err)}`));
});

// ---------- Session state ----------

let session: KitSession | null = null;
let sessionConfig: SessionConfig | null = null;
/** Name of the saved pattern being played, fixed at Start. */
let sessionPattern: string | undefined;
let counts: LiveCounts = { hit: 0, missed: 0, extra: 0 };
/** The session's hits so far, for the coach's occasional word. */
let sessionHits: TraceHit[] = [];
let coach: Coach | null = null;
/** Measures on the live strip so far. */
let stripMeasures = 0;
/** Offsets fixed at Start: what this session subtracts from its hits, shown and saved with it. */
let sessionOffsets: InputOffsets = offsets;
/** Input kind of every hit the session accepted. */
let sessionKinds: InputKind[] = [];
/** Length label chosen at Start (fixed-length sessions only), e.g. "2 min". */
let sessionLengthLabel: string | null = null;
/** Session measure from which the metronome drops out, or null without drop-out. */
let sessionDrop: number | null = null;
let rafId: number | null = null;
let audioCtx: AudioContext | null = null;
let metronome: Metronome | null = null;
/**
 * Beat grid of the click track: beat 0 at `start` (the count-in start, or the grid
 * origin without count-in). The first `countInBeats` beats always click.
 */
let clickGrid: { start: number; beatMs: number; beatsPerMeasure: number; countInBeats: number } | null = null;
let countingIn = false;
/** Set while Start waits for audio to start; Stop clears it to cancel that Start. */
let pendingArm: object | null = null;

/** Delay between Start and the first count-in click. */
const COUNT_IN_LEAD_MS = 300;

function updateControls(): void {
  const active = session !== null || pendingArm !== null;
  playButton.textContent = active ? 'Stop' : 'Start';
  playButton.classList.toggle('primary', !active);
  playButton.classList.toggle('danger', active);
  const unsaved = !savedPatterns.isSaved;
  playButton.disabled = !active && (configError !== null || unsaved || calibration.running);
  playError.textContent =
    configError !== null
      ? `Fix the pattern in Set up first: ${configError}`
      : unsaved && !active
        ? 'This pattern isn’t saved. Save it in Set up to play it.'
        : '';
  goPlayButton.textContent = configError === null && unsaved ? 'Save and go play →' : 'Go play →';
  countInSelect.disabled = active;
  lengthSelect.disabled = active;
  dropOutToggle.disabled = active || lengthSelect.value === '0' || !metronomeToggle.checked;
  form.setDisabled(active);
  savedPatterns.setDisabled(active);
  calibration.setBlocked(active);
  tapButton.classList.toggle('armed', session !== null);
  // Leaving the page would throw the take away.
  pageLinks.inert = active || calibration.running;
  keepAwake(active || calibration.running);
}

/**
 * Creates/resumes audio; call synchronously inside a user gesture. Resolves to the
 * metronome once its clock runs, or null if audio is unavailable or doesn't start.
 */
async function startAudio(): Promise<Metronome | null> {
  const ctx = audioContext();
  if (!ctx) return null;
  metronome ??= new Metronome(ctx);
  if (isVoiceId(soundSelect.value)) metronome.voice = soundSelect.value;
  return (await metronome.resume()) ? metronome : null;
}

/** The app's one AudioContext, created on first use; null if audio is unavailable. */
function audioContext(): AudioContext | null {
  try {
    audioCtx ??= new AudioContext();
  } catch {
    audioCtx = null;
  }
  return audioCtx;
}

/** Live offset text: for the input just played (`kind`), or every saved offset before any hit. */
function showSessionOffset(kind: InputKind | null): void {
  const kinds = kind ? [kind] : INPUT_KINDS.filter((k) => sessionOffsets[k] !== 0);
  const texts = kinds.map((k) => formatAppliedOffset({ kind: k, offsetMs: sessionOffsets[k] }));
  live.setOffset(texts.length === 0 ? 'none' : texts.join(' · '));
}

/**
 * (Re)starts clicks for the current grid: count-in always, the rest only with Metronome
 * checked, dropping out at the session's drop measure if it has one.
 */
function syncClicks(): void {
  if (!session || !clickGrid || !metronome) return;
  const g = clickGrid;
  const plan = buildClickPlan({
    countInBeats: g.countInBeats,
    beatsPerMeasure: g.beatsPerMeasure,
    metronome: metronomeToggle.checked,
    lengthMeasures: sessionConfig?.lengthMeasures ?? null,
    dropMeasure: sessionDrop,
  });
  metronome.start(g.start, g.beatMs, g.beatsPerMeasure, plan);
}

/** Drop-out notice for 0-based session measure `measure` (null before the origin). */
function dropNotice(measure: number | null): string | null {
  if (sessionDrop === null || measure === null || !metronomeToggle.checked) return null;
  const left = sessionDrop - measure;
  if (left > FADE_MEASURES) return null;
  if (left > 0) return `Metronome fading — off in ${left} measure${left === 1 ? '' : 's'}`;
  const length = sessionConfig?.lengthMeasures;
  const back = length === undefined ? null : returnMeasureFor(length, sessionDrop);
  return back !== null && measure >= back ? 'Click is back — are you still with it?' : 'Metronome off — keep time';
}

const playingStatus = (): string =>
  sessionConfig?.lengthMeasures === undefined
    ? 'Playing… stop playing to finish.'
    : 'Playing… the session ends by itself after the set length.';

async function arm(): Promise<void> {
  if (session || pendingArm || configError || !savedPatterns.isSaved || calibration.running) return;
  // Start is a user gesture: the only safe moment to create/resume audio.
  const audio = startAudio();
  const token = {};
  pendingArm = token;
  cancelPadLearn();
  updateSetupSummary();
  playResult.hidden = true;
  live.reset('Starting audio…');
  updateControls();
  const clicks = await audio;
  if (pendingArm !== token) return; // stopped while audio was starting
  pendingArm = null;
  // The audio clock runs now, so the grid fixed from here lines up with the clicks.
  const base = form.value;
  const lengthMeasures = lengthMeasuresFor(base);
  sessionConfig = lengthMeasures === undefined ? base : { ...base, lengthMeasures };
  session = new KitSession(sessionConfig);
  sessionPattern = savedPatterns.currentName;
  counts = { hit: 0, missed: 0, extra: 0 };
  sessionHits = [];
  stripMeasures = 0;
  sessionOffsets = offsets;
  sessionKinds = [];
  const lengthOption = LENGTH_OPTIONS.find((o) => String(o.seconds) === lengthSelect.value);
  sessionLengthLabel = lengthMeasures === undefined ? null : (lengthOption?.label ?? null);
  sessionDrop =
    lengthMeasures !== undefined && dropOutToggle.checked && metronomeToggle.checked
      ? Math.floor(lengthMeasures / 2)
      : null;
  coach = new Coach(
    sessionDrop === null || lengthMeasures === undefined
      ? null
      : { from: sessionDrop, to: returnMeasureFor(lengthMeasures, sessionDrop) ?? Infinity },
    checkEvery(session.measureMs),
  );
  const lengthText =
    lengthMeasures === undefined || !lengthOption
      ? ''
      : ` Length ${formatClock(lengthOption.seconds * 1000)} ≈ ${lengthMeasures} measure${lengthMeasures === 1 ? '' : 's'}` +
        `${sessionDrop === null ? '' : `, metronome fades out by measure ${sessionDrop + 1}`}.`;
  const countIn = Number(countInSelect.value);
  const beats = sessionConfig.beatsPerMeasure;
  const noAudio = clicks ? '' : 'Audio couldn’t start, so there are no clicks. ';
  if (countIn > 0) {
    const start = performance.now() + COUNT_IN_LEAD_MS;
    session.start(start + countIn * session.measureMs);
    clickGrid = { start, beatMs: session.measureMs / beats, beatsPerMeasure: beats, countInBeats: countIn * beats };
    countingIn = true;
    live.reset(`${noAudio}Count-in (${countIn} measure${countIn === 1 ? '' : 's'})… start playing after it.${lengthText}`);
    live.setCountIn(-1, beats);
    syncClicks();
  } else {
    clickGrid = null;
    countingIn = false;
    live.reset(`${noAudio}Waiting for first hit…${lengthText}`);
  }
  // Full length until the grid starts (count-in Off: the countdown starts at the first hit).
  live.setCountdown(lengthMeasures === undefined ? null : lengthMeasures * session.measureMs);
  showSessionOffset(null);
  updateControls();
  rafId = requestAnimationFrame(frame);
}

/** Stop button: ends the session, or cancels a Start still waiting for audio. */
function stop(): void {
  if (!pendingArm) {
    finish(true);
    return;
  }
  pendingArm = null;
  live.reset('Stopped. Press Start to begin.');
  updateControls();
}

function finish(endedEarly: boolean): void {
  if (!session || !sessionConfig) return;
  if (rafId !== null) cancelAnimationFrame(rafId);
  rafId = null;
  metronome?.stop();
  clickGrid = null;
  countingIn = false;
  form.setPlayhead(null);
  live.clearPopups();
  const started = session.started;
  const summary = session.summary();
  const cfg = sessionConfig;
  const kind = dominantKind(sessionKinds);
  const dropout =
    sessionDrop === null || cfg?.lengthMeasures === undefined
      ? null
      : { dropMeasure: sessionDrop, returnMeasure: returnMeasureFor(cfg.lengthMeasures, sessionDrop) };
  const lengthLabel = sessionLengthLabel;
  session = null;
  sessionConfig = null;
  sessionDrop = null;
  sessionLengthLabel = null;
  updateControls();

  // Nothing was played (stopped before the first hit, or a count-in session left silent).
  if (summary.totalExpected === 0 || !kind) {
    live.reset(started ? 'No hits recorded. Press Start to try again.' : 'Stopped. Press Start to begin.');
    return;
  }
  const applied: AppliedOffset = { kind, offsetMs: sessionOffsets[kind] };
  live.setStatus(endedEarly ? 'Stopped.' : 'Finished.');
  const extras = {
    ...(sessionPattern === undefined ? {} : { patternName: sessionPattern }),
    ...(lengthLabel === null ? {} : { lengthLabel }),
    ...(dropout === null ? {} : { dropMeasure: dropout.dropMeasure }),
    ...(dropout?.returnMeasure == null ? {} : { returnMeasure: dropout.returnMeasure }),
  };
  const entry = makeHistoryEntry(cfg, summary, new Date(), endedEarly, applied, extras);
  lastEntry = entry;
  const fullAnalysis = el('button', { type: 'button' }, 'Full analysis →');
  fullAnalysis.addEventListener('click', () => {
    showTab('progress');
    void openSession(entry);
  });
  const grade = entryGrade(entry);
  const kick = grade && compareKick(grade.clickTrace);
  playResult.replaceChildren(...(grade ? [renderResultSummary(grade, endedEarly, kick)] : []), el('div', { class: 'row' }, fullAnalysis));
  playResult.hidden = false;
  // Signed in, the list holds the whole account; only the copy in this browser is capped.
  history = addHistoryEntry(history, entry, sync.signedIn ? Infinity : MAX_HISTORY);
  saveHistory(history.slice(0, MAX_HISTORY));
  showHistory();
  sync.queue(entry);
}

/** The running session as the coach reads it. */
const sessionTrace = (): SessionTrace => ({
  stepsPerMeasure: (sessionConfig as SessionConfig).beatsPerMeasure * (sessionConfig as SessionConfig).subdivision,
  toleranceMs: (sessionConfig as SessionConfig).toleranceMs,
  hits: sessionHits,
  missed: [],
});

function frame(): void {
  rafId = requestAnimationFrame(frame);
  if (!session?.started || !sessionConfig) return;
  const now = performance.now();
  if (session.isFinished(now)) {
    finish(false);
    return;
  }
  const sinceOrigin = now - (session.gridOrigin as number);
  if (countingIn && sinceOrigin < 0 && clickGrid) {
    const beat = Math.floor((now - clickGrid.start) / clickGrid.beatMs);
    live.setCountIn(beat < 0 ? -1 : beat % clickGrid.beatsPerMeasure, clickGrid.beatsPerMeasure);
  } else if (countingIn) {
    countingIn = false;
    live.setCountIn(null, 0);
    live.setStatus(playingStatus());
  }
  const elapsed = Math.max(0, sinceOrigin);
  const measure = sinceOrigin < 0 ? null : Math.floor(elapsed / session.measureMs);
  const total = sessionConfig.lengthMeasures ?? null;
  // The last note's match window reaches past the final bar line: keep showing the last measure.
  live.setMeasure(measure === null ? null : total === null ? measure + 1 : Math.min(measure + 1, total), total);
  const end = session.endTime;
  live.setCountdown(end === null ? null : end - Math.max(now, session.gridOrigin as number));
  live.setNotice(dropNotice(measure));
  const patternMs = session.measureMs * (sessionConfig.measures ?? 1);
  // No click, no moving highlight either: it would give the beat away.
  const clickOff = measure !== null && coach?.isQuiet(measure);
  form.setPlayhead(sinceOrigin < 0 || clickOff ? null : Math.floor((elapsed % patternMs) / session.stepMs));
  const missed = session.missedSoFar(now);
  if (missed > counts.missed) live.showMiss();
  counts.missed = missed;
  const word = measure === null ? null : coach?.update(measure, sessionTrace);
  if (word) live.showWord(word);
  // Half a beat after the bar line, so a late last note isn't shown as missed first.
  const halfBeat = session.measureMs / sessionConfig.beatsPerMeasure / 2;
  const finished = Math.floor((sinceOrigin - halfBeat) / session.measureMs);
  if (coach && finished > stripMeasures) {
    stripMeasures = finished;
    live.setStrip(coach.latest(finished, { ...sessionTrace(), missed: session.summary().missedNotes }));
  }
  live.setCounts(counts);
}

/** Drums whose own MIDI pad has been hit since the page loaded (see hitCounts). */
const padsHeard = new Set<Voice>();

function handleHit(rawTimeMs: number, kind: InputKind, voice: Voice, velocity?: number): void {
  if (currentTab === 'setup') showInputTest(kind, voice, velocity);
  if (calibration.running) {
    calibration.hit(rawTimeMs, kind);
    return;
  }
  if (kind === 'midi') padsHeard.add(voice);
  const { drum } = form;
  if (!hitCounts(input, drum, kind, voice, padsHeard.has(drum))) {
    if (session && kind !== input) {
      playKeys.classList.add('warn');
      playKeys.textContent = `That hit came from ${INPUT_LABEL[kind]}, but your input is ${INPUT_LABEL[input]}, so it wasn’t counted. Change it in Settings.`;
    }
    return;
  }
  tapButton.classList.remove('flash');
  void tapButton.offsetWidth; // restart the flash animation
  tapButton.classList.add('flash');
  // Remove the calibrated input latency/habit offset for this kind of input.
  const timeMs = rawTimeMs - sessionOffsets[kind];
  if (!session || (session.started && session.isFinished(timeMs))) return;
  const wasStarted = session.started;
  const event: HitEvent | null = session.hit(timeMs, drum, velocity);
  if (!event) return; // e.g. a stray hit during the count-in
  sessionKinds.push(kind);
  showSessionOffset(kind);
  counts[event.result === 'extra' ? 'extra' : 'hit']++;
  sessionHits.push({ ...event, result: event.anchor ? 'anchor' : event.result });
  const stepsPerMeasure = Math.round(session.measureMs / session.stepMs);
  live.showHit(event, isAccented(sessionConfig?.accents, event, stepsPerMeasure));
  live.setCounts(counts);
  if (!wasStarted && sessionConfig) {
    live.setStatus(playingStatus());
    const beats = sessionConfig.beatsPerMeasure;
    clickGrid = {
      start: session.gridOrigin as number,
      beatMs: session.measureMs / beats,
      beatsPerMeasure: beats,
      countInBeats: 0,
    };
    syncClicks();
  }
}

playButton.addEventListener('click', () => {
  if (session || pendingArm) stop();
  else void arm();
});
metronomeToggle.addEventListener('change', () => {
  saveMetronome(metronomeToggle.checked);
  syncClicks();
  updateControls();
  updateSetupSummary();
});
lengthSelect.addEventListener('change', () => {
  saveLength(Number(lengthSelect.value));
  updateControls();
  updateSetupSummary();
  if (showSelect.value === 'same') showHistory();
});
dropOutToggle.addEventListener('change', () => {
  saveDropOut(dropOutToggle.checked);
  updateSetupSummary();
});
showSelect.addEventListener('change', showHistory);
countInSelect.addEventListener('change', () => {
  saveCountIn(Number(countInSelect.value));
  updateSetupSummary();
});
soundSelect.addEventListener('change', () => {
  if (!isVoiceId(soundSelect.value)) return;
  saveVoice(soundSelect.value);
  updateSetupSummary();
  void startAudio().then((m) => m?.preview());
});

// ---------- Inputs ----------

attachKeyboard(handleHit);
attachTapButton(tapButton, handleHit);
attachTapButton(calibration.tapButton, handleHit);
attachTapButton(inputPad, handleHit);

/** Shows the setup of the input in use, and limits the drums to those it can play. */
function showInput(): void {
  for (const [kind, button] of inputButtons) button.setAttribute('aria-pressed', String(kind === input));
  for (const [kind, node] of Object.entries(inputSetup)) node.hidden = kind !== input;
  inputHint.textContent = {
    keyboard: 'For testing: press Space, or tap the pad on the Play tab.',
    trigger: 'The piezo box on USB.',
    midi: 'An electronic kit or MIDI pad on USB. Plays the hi-hat, snare or kick, one at a time.',
  }[input];
  inputSummary.textContent = `You play with: ${INPUT_LABEL[input]}. Hits from anything else are ignored.`;
  tapButton.hidden = input !== 'keyboard';
  form.setPlayable(drumsFor(input));
  savedPatterns.render();
  updateControls();
  updateSetupSummary();
}

function chooseInput(kind: InputKind): void {
  if (session || pendingArm) return;
  cancelPadLearn();
  saveInput(kind);
  input = kind;
  showInput();
}

function setMidiMessage(text: string, warn = false): void {
  midiMessage.textContent = text;
  midiMessage.classList.toggle('warn', warn);
}

function showMidiStatus(status: MidiStatus): void {
  switch (status.kind) {
    case 'pending':
      setMidiMessage('Looking for MIDI devices…');
      return;
    case 'unsupported':
      setMidiMessage(
        'This browser has no Web MIDI (e.g. Safari, Firefox). Use Chrome or Edge for your kit.',
        true,
      );
      return;
    case 'denied':
      setMidiMessage(`MIDI access was denied (${status.message}).`, true);
      return;
    case 'ready': {
      const previous = midiSelect.value || ALL_INPUTS;
      midiSelect.replaceChildren(
        el('option', { value: ALL_INPUTS }, 'All inputs'),
        ...status.inputs.map((i) => el('option', { value: i.id }, i.name)),
      );
      const keep = status.inputs.some((i) => i.id === previous) ? previous : ALL_INPUTS;
      midiSelect.value = keep;
      midi.select(keep);
      midiSelect.disabled = false;
      setMidiMessage(
        status.inputs.length === 0
          ? 'No MIDI devices found. Plug in your kit — it shows up here.'
          : `${status.inputs.length} MIDI device${status.inputs.length === 1 ? '' : 's'} connected: ` +
              status.inputs.map((i) => i.name).join(', '),
      );
      return;
    }
  }
}

const midi = new MidiHitSource(handleHit, showMidiStatus, (note) =>
  padNotes.kick.includes(note) ? 'kick' : padNotes.hihat.includes(note) ? 'hihat' : 'snare',
);

/** The pad whose "Learn" waits for the next MIDI note, or null. */
let learningPad: LearnedPad | null = null;

/** Stops waiting for a pad's note (card closed, session started, or the button clicked again). */
function cancelPadLearn(): void {
  if (learningPad === null) return;
  const pad = learningPad;
  learningPad = null;
  midi.learnNext(null);
  showPadNotes(pad);
}

function showPadNotes(pad: LearnedPad): void {
  const notes = padNotes[pad];
  const defaults = DEFAULT_PAD_NOTES[pad];
  const learned = notes.length !== defaults.length || notes.some((n, i) => n !== defaults[i]);
  padNoteText[pad].textContent = `${PAD_NAME[pad]}: ${learned ? `MIDI note ${notes.join(', ')}` : 'standard notes'}`;
  learnButtons[pad].textContent = `Learn ${pad === 'kick' ? 'kick' : 'hi-hat'} pad`;
}
for (const pad of ['hihat', 'kick'] as const) {
  showPadNotes(pad);
  learnButtons[pad].addEventListener('click', () => {
    const was = learningPad;
    cancelPadLearn();
    if (was === pad) return;
    learningPad = pad;
    learnButtons[pad].textContent = 'Cancel';
    padNoteText[pad].textContent = `Hit your ${pad === 'kick' ? 'kick pedal' : 'hi-hat'}…`;
    midi.learnNext((note) => {
      learningPad = null;
      padNotes[pad] = [note];
      savePadNotes(pad, padNotes[pad]);
      // One note can't be both drums: a note learned for one pad leaves the other's list.
      const other: LearnedPad = pad === 'kick' ? 'hihat' : 'kick';
      if (padNotes[other].includes(note)) {
        padNotes[other] = padNotes[other].filter((n) => n !== note);
        if (padNotes[other].length === 0) padNotes[other] = [...DEFAULT_PAD_NOTES[other]].filter((n) => n !== note);
        savePadNotes(other, padNotes[other]);
        showPadNotes(other);
      }
      showPadNotes(pad);
    });
  });
}
midiSelect.addEventListener('change', () => midi.select(midiSelect.value));
showInput();
if (loadInput() === null && input === 'trigger') {
  // Patterns from before inputs were chosen are on the snare, which the trigger box doesn't play.
  form.snareToTap();
  saveInput(input);
}
void midi.init();

if (loadTriggerEnabled()) trigger.reconnect();

form.emit();
