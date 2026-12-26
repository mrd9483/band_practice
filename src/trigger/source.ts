import type { HitHandler } from '../input';
import { BoardClock } from './clock';
import { BAUD, type TriggerLink, type TriggerPort } from './link';
import { parseTriggerLine, triggerVelocity, type TriggerSettings } from './protocol';
import { triggerTransport } from './transport';

export type TriggerStatus =
  | { kind: 'off' }
  | { kind: 'unsupported' }
  | { kind: 'connecting' }
  | { kind: 'error'; message: string }
  | { kind: 'on' };

interface TriggerEvents {
  onStatus(status: TriggerStatus): void;
  /** The box reported its settings: on connecting and after every change. */
  onSettings(settings: TriggerSettings): void;
  onLevel(level: number): void;
  /** Every hit's raw peak, for the signal view. */
  onPeak(peak: number): void;
}

/** Opening the port resets the Nano, which reports its settings once it has started. */
const ASK_AFTER_MS = 2500;
const GIVE_UP_AFTER_MS = 4000;

/**
 * The piezo trigger box over USB: every hit becomes a snare hit at the time the box measured,
 * with its peak as the velocity. The app plays the metronome; the box's own click stays off.
 */
export class TriggerHitSource {
  private link: TriggerLink | null = null;
  /** Identifies the current connection attempt; stop() or a newer attempt replaces it. */
  private token: object | null = null;
  private settings: TriggerSettings | null = null;
  private clock = new BoardClock();
  private timers: number[] = [];
  /** Last line received before the settings, to tell a silent box from one with another sketch. */
  private heard = '';

  constructor(
    private readonly onHit: HitHandler,
    private readonly events: TriggerEvents,
  ) {}

  static get supported(): boolean {
    return triggerTransport() !== null;
  }

  get active(): boolean {
    return this.token !== null;
  }

  /** Asks which port to use, then connects; call inside a click. False if no port was picked. */
  async choose(): Promise<boolean> {
    const transport = triggerTransport();
    if (!transport) {
      this.events.onStatus({ kind: 'unsupported' });
      return false;
    }
    let port: TriggerPort;
    try {
      port = await transport.request();
    } catch (err) {
      const closed = err instanceof DOMException && err.name === 'NotFoundError';
      const message = closed ? `No box picked (looked by ${transport.label}).` : err instanceof Error ? err.message : String(err);
      this.events.onStatus({ kind: 'error', message });
      return false;
    }
    await this.connect(port);
    return true;
  }

  /** Connects without asking when exactly one box was allowed before. */
  async reconnect(): Promise<void> {
    const ports = (await triggerTransport()?.known().catch(() => [])) ?? [];
    if (ports.length === 1 && !this.active) await this.connect(ports[0]);
  }

  send(command: string): void {
    void this.link?.send(command);
  }

  async stop(): Promise<void> {
    const link = this.detach();
    this.events.onStatus({ kind: 'off' });
    await link?.send('e0');
    await link?.close();
  }

  private detach(): TriggerLink | null {
    const link = this.link;
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
    this.link = null;
    this.token = null;
    this.settings = null;
    return link;
  }

  private fail(message: string): void {
    void this.detach()?.close();
    this.events.onStatus({ kind: 'error', message });
  }

  private async connect(port: TriggerPort): Promise<void> {
    await this.detach()?.close();
    const token = {};
    this.token = token;
    this.clock = new BoardClock();
    this.heard = '';
    this.events.onStatus({ kind: 'connecting' });
    let link: TriggerLink;
    try {
      link = await port.open({
        onLine: (line, at) => {
          if (this.token === token) this.handleLine(line, at);
        },
        onLost: () => {
          if (this.token === token) this.fail('The trigger box was disconnected.');
        },
      });
    } catch {
      if (this.token === token) this.fail(port.openHelp);
      return;
    }
    if (this.token !== token) {
      await link.close();
      return;
    }
    this.link = link;
    this.timers = [
      window.setTimeout(() => this.settings ?? this.send('p'), ASK_AFTER_MS),
      window.setTimeout(() => {
        if (!this.settings) this.fail(`${this.heard ? `The box answered with something else: “${this.heard}”` : 'The box is connected but sent nothing'}. Upload drum_trainer.ino to it, then connect again.`);
      }, GIVE_UP_AFTER_MS),
    ];
  }

  private handleLine(line: string, at: number): void {
    const message = parseTriggerLine(line);
    if (!this.settings && line.trim()) this.heard = line.trim().slice(0, 60);
    if (!message) return;
    if (message.type === 'settings') {
      const first = this.settings === null;
      this.settings = message.settings;
      if (first) {
        // Levels also drive the clock conversion, so they stay on while connected.
        this.send('e1');
        this.events.onStatus({ kind: 'on' });
      }
      if (message.settings.running) this.send('x');
      this.events.onSettings(message.settings);
      return;
    }
    if (!this.settings) {
      if (message.type === 'old-sketch') {
        this.fail('The box has the older tuning sketch. Upload drum_trainer.ino to it, then connect again.');
      }
      return;
    }
    if (message.type === 'level') {
      this.clock.level(at);
      this.events.onLevel(message.level);
    } else if (message.type === 'hit') {
      // The box reports a hit after its peak window; the line (with CR LF) then takes 10 bits a byte.
      const sendMs = ((line.trim().length + 2) * 10_000) / BAUD;
      const time = this.clock.hit(message.boardUs, at - this.settings.scan - sendMs);
      this.events.onPeak(message.peak);
      this.onHit(time, 'trigger', 'snare', triggerVelocity(message.peak, this.settings.ref === 1));
    }
  }
}
