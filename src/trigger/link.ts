/** An open connection to the box, whatever carries it (serial port or USB now, Wi-Fi later). */
export interface TriggerLink {
  send(command: string): Promise<void>;
  close(): Promise<void>;
}

export interface LinkHandlers {
  /** `at`: performance.now() when the line arrived. */
  onLine(line: string, at: number): void;
  /** The connection ended without close(). */
  onLost(): void;
}

/** A box the player allowed the page to use. */
export interface TriggerPort {
  /** Rejects when it can't be opened, e.g. because another program has it. */
  open(handlers: LinkHandlers): Promise<TriggerLink>;
  /** What to tell the player when open() rejects. */
  readonly openHelp: string;
}

/** One way for the browser to reach the box. */
export interface TriggerTransport {
  /** Names this way in messages, e.g. "USB". */
  readonly label: string;
  /** Shows the browser's picker; call inside a click. Rejects when it is closed without a choice. */
  request(): Promise<TriggerPort>;
  /** Boxes allowed earlier, usable without asking. */
  known(): Promise<TriggerPort[]>;
}

export const BAUD = 115200;

const MAX_LINE = 200;

/** Splits incoming bytes into lines; an unfinished line waits for the next chunk. A reset can send a run of NULs. */
export function lineReader(onLine: LinkHandlers['onLine']): (chunk: BufferSource, at: number) => void {
  const decoder = new TextDecoder();
  let rest = '';
  return (chunk, at) => {
    const lines = (rest + decoder.decode(chunk, { stream: true }).replaceAll('\0', '')).split('\n');
    rest = lines.pop() ?? '';
    // Longer than any line of the box: noise or another sketch. Pass it on rather than collect it.
    if (rest.length > MAX_LINE) {
      lines.push(rest);
      rest = '';
    }
    for (const line of lines) onLine(line, at);
  };
}

export const encodeCommand = (command: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(`${command}\n`);
