import { pitchClass } from './notes';

export type Color = (name: string) => string;

export interface TracePoint {
  t: number;
  midi: number;
  /** CSS colour variable of the line up to this point. */
  color: string;
}

export interface Bar {
  /** Milliseconds, on the same clock as `Highway.t`. */
  start: number;
  length: number;
  midi: number;
  label: string;
  /** 'free': not scored. */
  state: 'ahead' | 'hit' | 'missed' | 'free';
}

export interface Highway {
  bars: readonly Bar[];
  trace: readonly (TracePoint | null)[];
  /** Time at the now line, or null for a still picture without one. */
  t: number | null;
  /** Time span shown. */
  from: number;
  to: number;
  /** True while the app plays the notes, which light up. */
  playing: boolean;
}

const LEFT = 32;
const BAR_HEIGHT = 22;

/** Draws a named line for every note of the scale within `h`. */
export function drawNoteLines(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  y: (midi: number) => number,
  scale: readonly number[],
  color: Color,
  nameOf: (midi: number) => string,
  target?: number,
): void {
  g.font = '12px system-ui';
  g.textBaseline = 'middle';
  for (let m = 0; m <= 127; m++) {
    if (!scale.includes(pitchClass(m)) || y(m) < 0 || y(m) > h) continue;
    const hit = target === m;
    g.lineWidth = hit ? 14 : 1;
    g.globalAlpha = hit ? 0.3 : 1;
    g.strokeStyle = color(hit ? 'perfect' : 'border');
    g.beginPath();
    g.moveTo(30, y(m));
    g.lineTo(w, y(m));
    g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = color('muted');
    g.fillText(nameOf(m), 8, y(m));
  }
}

const FILL: Record<Bar['state'], string> = { ahead: 'blue', hit: 'perfect', missed: 'missed', free: 'border' };

/** Draws notes as bars that scroll towards the now line, with the sung pitch over them. */
export function drawHighway(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  y: (midi: number) => number,
  color: Color,
  { bars, trace, t, from, to, playing }: Highway,
): void {
  const x = (ms: number): number => LEFT + ((ms - from) / (to - from)) * (w - LEFT);

  g.save();
  g.beginPath();
  g.rect(LEFT, 0, w - LEFT, h);
  g.clip();

  g.font = '700 14px system-ui';
  for (const bar of bars) {
    if (bar.start + bar.length < from || bar.start > to) continue;
    const sounding = t !== null && t >= bar.start && t < bar.start + bar.length;
    const judged = bar.state === 'hit' || bar.state === 'missed';
    const left = x(bar.start);
    const width = Math.max(4, x(bar.start + bar.length) - left);
    g.fillStyle = color(sounding && playing ? 'accent' : FILL[bar.state]);
    g.globalAlpha = judged ? 0.55 : 1;
    g.beginPath();
    g.roundRect(left, y(bar.midi) - BAR_HEIGHT / 2, width, BAR_HEIGHT, Math.min(7, width / 2));
    g.fill();
    g.globalAlpha = 1;
    if (sounding) {
      g.strokeStyle = color('text');
      g.lineWidth = 2;
      g.stroke();
    }
    if (bar.label && g.measureText(bar.label).width + 8 <= width) {
      g.fillStyle = color('text');
      g.fillText(bar.label, left + Math.min(8, (width - g.measureText(bar.label).width) / 2), y(bar.midi) + 1);
    }
  }

  if (t !== null) {
    g.strokeStyle = color('accent');
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(x(t), 0);
    g.lineTo(x(t), h);
    g.stroke();
  }

  g.lineWidth = 4;
  g.lineCap = 'round';
  for (let i = 1; i < trace.length; i++) {
    const a = trace[i - 1];
    const b = trace[i];
    // A jump this large is the octave folding to another note, not the voice.
    if (!a || !b || Math.abs(a.midi - b.midi) > 6) continue;
    g.strokeStyle = color(b.color);
    g.beginPath();
    g.moveTo(x(a.t), y(a.midi));
    g.lineTo(x(b.t), y(b.midi));
    g.stroke();
  }
  g.restore();
}
