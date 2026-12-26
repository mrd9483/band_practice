/** The part of a Web Serial port the app uses (TypeScript's DOM types don't include Web Serial). */
export interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}

interface SerialLike extends EventTarget {
  requestPort(): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

/** Web Serial, or null where the browser has none. */
export const webSerial = (): SerialLike | null => (navigator as Navigator & { serial?: SerialLike }).serial ?? null;

export const BAUD = 115200;

/** An open connection to the box, whatever carries it (USB serial now, Wi-Fi later). */
export interface TriggerLink {
  send(command: string): Promise<void>;
  close(): Promise<void>;
}

interface LinkHandlers {
  /** `at`: performance.now() when the line arrived. */
  onLine(line: string, at: number): void;
  /** The connection ended without close(). */
  onLost(): void;
}

/** Opens `port`; rejects when it can't be opened, e.g. because another program has it. */
export async function openSerialLink(port: SerialPortLike, { onLine, onLost }: LinkHandlers): Promise<TriggerLink> {
  await port.open({ baudRate: BAUD });
  if (!port.readable || !port.writable) throw new Error('The port has no data streams.');
  const reader = port.readable.getReader();
  const writer = port.writable.getWriter();
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    writer.releaseLock();
    await port.close().catch(() => undefined);
  };
  const lost = (): void => {
    if (closed) return;
    void close();
    onLost();
  };

  const read = async (): Promise<void> => {
    const decoder = new TextDecoder();
    let rest = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done || closed) return;
      const at = performance.now();
      const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (!closed) onLine(line, at);
    }
  };
  read().then(lost, lost);

  return {
    close,
    send: async (command) => {
      if (closed) return;
      try {
        await writer.write(new TextEncoder().encode(`${command}\n`));
      } catch {
        lost();
      }
    },
  };
}
