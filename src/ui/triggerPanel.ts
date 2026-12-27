import type { HitHandler } from '../input';
import { LEVEL_MS, MAX_READING, suggestThreshold, type TriggerSettings } from '../trigger/protocol';
import { TriggerHitSource, type TriggerStatus } from '../trigger/source';
import { isAndroid } from '../trigger/transport';
import { el } from './dom';

interface SliderSpec {
  key: keyof TriggerSettings;
  /** Letter of the box's command that sets it. */
  command: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  help: string;
}

const SLIDERS: readonly SliderSpec[] = [
  { key: 'threshold', command: 't', label: 'Threshold', min: 1, max: 600, step: 1, unit: '', help: 'Raise it if you get ghost hits. Lower it if soft hits are missed.' },
  { key: 'percent', command: 'r', label: 'Bounce filter strength', min: 0, max: 100, step: 5, unit: '%', help: 'Raise it if one tap counts twice.' },
  { key: 'fade', command: 'f', label: 'Bounce filter length', min: 0, max: 600, step: 10, unit: ' ms', help: 'Lower it if quiet notes after loud ones go missing.' },
  { key: 'lockout', command: 'l', label: 'Lockout', min: 5, max: 300, step: 5, unit: ' ms', help: 'Nothing counts for this long after a hit.' },
  { key: 'scan', command: 's', label: 'Peak window', min: 1, max: 20, step: 1, unit: ' ms', help: 'How long to look for the top of each hit.' },
];

/** Levels shown: 2.5 seconds. */
const SHOWN_LEVELS = 500;
/** Levels in a noise measurement: 3 seconds. */
const NOISE_LEVELS = 600;
/** Hands-off readings above this mean a wiring fault rather than noise. */
const FAULT_LEVEL = 500;
/** Peaks from here on are cut off by the box's input range. */
const CLIPPED_PEAK = 1020;
const SCOPE_HEIGHT = 150;

interface Deps {
  onHit: HitHandler;
  /** The connection changed; `on` while hits can come in. */
  onChange(on: boolean): void;
  /** Whether to reconnect by itself on the next visit. */
  saveEnabled(enabled: boolean): void;
}

/** Input setup for the piezo trigger box: connecting, the live signal, and its detection settings. */
export class TriggerPanel {
  readonly element: HTMLElement;
  private readonly source: TriggerHitSource;
  private readonly button = el('button', { type: 'button' }, 'Connect trigger box');
  private readonly message = el('p', { class: 'midi-message', role: 'status' });
  private readonly controls: HTMLElement;
  private readonly scope = el('canvas', { class: 'trigger-scope', role: 'img', 'aria-label': 'Live signal from the trigger, last 2.5 seconds' });
  private readonly warning = el('p', { class: 'midi-message warn' });
  private readonly noiseButton = el('button', { type: 'button' }, 'Measure noise');
  private readonly applyButton = el('button', { type: 'button', hidden: '' });
  private readonly noiseText = el('p', { class: 'trigger-note' });
  private readonly boost = el('input', { type: 'checkbox' });
  private readonly sliders = new Map<keyof TriggerSettings, { show(value: number): void }>();

  private settings: TriggerSettings | null = null;
  private levels: number[] = [];
  /** Levels received since connecting; hits are marked on this scale. */
  private total = 0;
  private marks: Array<{ at: number; peak: number }> = [];
  private noise: { highest: number; left: number } | null = null;
  private suggested = 0;
  private rafId: number | null = null;

  constructor(private readonly deps: Deps) {
    this.source = new TriggerHitSource(deps.onHit, {
      onStatus: (s) => this.showStatus(s),
      onSettings: (s) => this.showSettings(s),
      onLevel: (v) => this.addLevel(v),
      onPeak: (peak) => {
        // A hit is reported once its peak window ends, so mark it that much earlier.
        this.marks.push({ at: this.total - (this.settings?.scan ?? 0) / LEVEL_MS, peak });
        this.marks = this.marks.filter((m) => m.at > this.total - 2 * SHOWN_LEVELS);
      },
    });
    this.controls = el(
      'div',
      { class: 'trigger-controls', hidden: '' },
      this.warning,
      el(
        'details',
        {},
        el('summary', {}, 'Signal and sensitivity'),
        this.scope,
        el(
          'p',
          { class: 'trigger-key' },
          el('span', { class: 'signal' }, 'Signal'),
          el('span', { class: 'limit' }, 'Needed to count'),
          el('span', {}, '▼ counted hit'),
        ),
        el('div', { class: 'row' }, this.noiseButton, this.applyButton),
        this.noiseText,
        ...SLIDERS.map((s) => this.slider(s)),
        el('label', { class: 'check' }, this.boost, ' Sensitivity boost'),
        el('p', { class: 'trigger-note' }, `Makes readings about 4.5 times larger. Turn it off if hits reach ${MAX_READING}.`),
      ),
    );
    this.element = el(
      'div',
      { class: 'trigger-setup' },
      el('div', { class: 'row' }, this.button),
      this.message,
      this.controls,
      isAndroid()
        ? el(
            'p',
            { class: 'trigger-note' },
            'Box not listed? Some boxes don’t start on a USB-C to USB-C cable. Use a USB OTG adapter with a USB-A cable.',
          )
        : el(
            'p',
            { class: 'trigger-note' },
            'To test the box on its own, disconnect it here and use the ',
            el('a', { href: `${import.meta.env.BASE_URL}trainer.html`, target: '_blank', rel: 'noopener' }, 'standalone trainer'),
            '.',
          ),
    );

    this.button.addEventListener('click', () => void this.toggle());
    this.noiseButton.addEventListener('click', () => this.measureNoise());
    this.applyButton.addEventListener('click', () => {
      this.source.send(`t${this.suggested}`);
      this.applyButton.hidden = true;
    });
    this.boost.addEventListener('change', () => this.source.send(`a${this.boost.checked ? 1 : 0}`));
    if (!TriggerHitSource.supported) this.button.disabled = true;
    this.resetNoise();
  }

  /** Reconnects to the box used last time, if the browser still allows it. */
  reconnect(): void {
    void this.source.reconnect();
  }

  private async toggle(): Promise<void> {
    if (this.source.active) {
      this.deps.saveEnabled(false);
      await this.source.stop();
    } else if (await this.source.choose()) {
      this.deps.saveEnabled(true);
    }
  }

  private slider({ key, command, label, min, max, step, unit, help }: SliderSpec): HTMLElement {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
    const output = el('output');
    let dragging = false;
    input.addEventListener('input', () => {
      dragging = true;
      output.textContent = input.value + unit;
    });
    input.addEventListener('change', () => {
      dragging = false;
      this.source.send(command + input.value);
    });
    this.sliders.set(key, {
      show: (value) => {
        if (dragging) return;
        input.value = String(value);
        output.textContent = value + unit;
      },
    });
    return el(
      'label',
      { class: 'trigger-slider' },
      el('span', { class: 'row spread' }, el('span', {}, label), output),
      input,
      el('small', {}, help),
    );
  }

  private showStatus(status: TriggerStatus): void {
    const on = status.kind === 'on';
    this.controls.hidden = !on;
    this.button.textContent = on || status.kind === 'connecting' ? 'Disconnect trigger box' : 'Connect trigger box';
    this.message.classList.toggle('warn', status.kind === 'error' || status.kind === 'unsupported');
    this.message.textContent = {
      off: '',
      unsupported: 'This browser can’t reach the trigger box. Use Chrome on Android, or Chrome or Edge on a computer.',
      connecting: 'Waiting for the trigger box…',
      error: status.kind === 'error' ? status.message : '',
      on:
        'Trigger box connected. Each tap should light the pad here once. ' +
        'Calibrate latency for it in Settings before you trust the timing.',
    }[status.kind];
    this.levels = [];
    this.marks = [];
    this.total = 0;
    this.resetNoise();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = on ? requestAnimationFrame(this.frame) : null;
    this.deps.onChange(on);
  }

  private showSettings(settings: TriggerSettings): void {
    this.settings = settings;
    for (const [key, slider] of this.sliders) slider.show(settings[key]);
    this.boost.checked = settings.ref === 1;
  }

  private resetNoise(): void {
    this.noise = null;
    this.noiseButton.disabled = false;
    this.applyButton.hidden = true;
    this.noiseText.textContent = 'Listens for 3 seconds with hands off, then suggests a threshold.';
  }

  private measureNoise(): void {
    this.noise = { highest: 0, left: NOISE_LEVELS };
    this.noiseButton.disabled = true;
    this.applyButton.hidden = true;
    this.noiseText.textContent = 'Hands off…';
  }

  private addLevel(level: number): void {
    this.levels.push(level);
    if (this.levels.length > SHOWN_LEVELS) this.levels.shift();
    this.total++;
    if (!this.noise) return;
    this.noise.highest = Math.max(this.noise.highest, level);
    if (--this.noise.left > 0) return;
    const { highest } = this.noise;
    this.noise = null;
    this.noiseButton.disabled = false;
    if (highest > FAULT_LEVEL) {
      this.noiseText.textContent = `The signal reached ${highest} at rest. Check the wiring and solder joints.`;
      return;
    }
    this.suggested = suggestThreshold(highest);
    this.noiseText.textContent = `Highest at rest: ${highest}. Use ${this.suggested} or more, but keep it below your softest hit.`;
    this.applyButton.textContent = `Set threshold to ${this.suggested}`;
    this.applyButton.hidden = false;
  }

  private readonly frame = (): void => {
    this.rafId = requestAnimationFrame(this.frame);
    // Hidden while practising: leave the main thread to the hits.
    if (this.scope.offsetParent !== null) this.draw();
  };

  private setWarning(text: string): void {
    if (this.warning.textContent !== text) this.warning.textContent = text;
  }

  private draw(): void {
    const s = this.settings;
    const g = this.scope.getContext('2d');
    if (!s || !g) return;
    const ratio = window.devicePixelRatio || 1;
    const w = this.scope.clientWidth;
    const h = SCOPE_HEIGHT;
    if (this.scope.width !== Math.round(w * ratio) || this.scope.height !== Math.round(h * ratio)) {
      this.scope.width = Math.round(w * ratio);
      this.scope.height = Math.round(h * ratio);
    }
    const style = getComputedStyle(this.scope);
    const colour = (name: string): string => style.getPropertyValue(name).trim();
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    g.font = '12px system-ui, sans-serif';

    const left = 38;
    const right = w - 8;
    const top = 20;
    const bottom = h - 22;
    const highest = Math.max(s.threshold * 1.4, ...this.levels);
    const max = [32, 64, 128, 256, 512].find((m) => highest <= m) ?? MAX_READING;
    const x = (i: number): number => left + ((right - left) * i) / (SHOWN_LEVELS - 1);
    const y = (v: number): number => bottom - ((bottom - top) * Math.min(v, max)) / max;
    /** Left edge of the data: a part-filled buffer sits at the right, next to "now". */
    const pad = SHOWN_LEVELS - this.levels.length;

    g.fillStyle = colour('--muted');
    g.textAlign = 'right';
    g.fillText(String(max), left - 6, top + 4);
    g.fillText('0', left - 6, bottom + 4);
    g.fillText('now', right, h - 5);
    g.textAlign = 'left';
    g.fillText('2.5 s ago', left, h - 5);
    g.strokeStyle = colour('--border');
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(left, bottom + 0.5);
    g.lineTo(right, bottom + 0.5);
    g.stroke();

    const line = (values: number[], stroke: string, width: number): void => {
      g.strokeStyle = stroke;
      g.lineWidth = width;
      g.beginPath();
      values.forEach((v, i) => g.lineTo(x(pad + i), y(v)));
      g.stroke();
    };
    line(this.levels, colour('--sky'), 1.5);

    // The level a hit had to reach, as the box computes it: blocked, then fading back to the threshold.
    const start = this.total - this.levels.length;
    let next = 0;
    const limits = this.levels.map((_, i) => {
      const t = start + i;
      while (next < this.marks.length && this.marks[next].at <= t) next++;
      const hit = this.marks[next - 1];
      if (!hit) return s.threshold;
      const since = (t - hit.at) * LEVEL_MS;
      if (since < s.lockout) return max;
      if (since >= s.fade) return s.threshold;
      return Math.max(s.threshold, (((hit.peak * s.percent) / 100) * (s.fade - since)) / s.fade);
    });
    line(limits, colour('--accent'), 2);

    const shown = this.marks.filter((m) => m.at >= start);
    g.fillStyle = colour('--text');
    g.textAlign = 'center';
    for (const m of shown) g.fillText('▼', x(pad + m.at - start), 12);

    this.setWarning(
      s.threshold < 1
        ? 'The threshold is 0, so everything counts as a hit. Measure the noise to set one.'
        : shown.some((m) => m.peak >= CLIPPED_PEAK)
          ? s.ref === 1
            ? 'Hits are maxing out. Turn off the sensitivity boost.'
            : 'Hits are maxing out. Soften the contact with the piezo.'
          : '',
    );
  }
}
