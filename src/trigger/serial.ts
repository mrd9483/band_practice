import { BAUD, encodeCommand, lineReader, type LinkHandlers, type TriggerLink, type TriggerPort, type TriggerTransport } from './link';

/** The part of Web Serial the app uses (TypeScript's DOM types don't include it). */
interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array<ArrayBuffer>> | null;
  readonly writable: WritableStream<Uint8Array<ArrayBuffer>> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}
interface SerialLike {
  requestPort(): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

async function openSerialLink(port: SerialPortLike, { onLine, onLost }: LinkHandlers): Promise<TriggerLink> {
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
    const feed = lineReader((line, at) => {
      if (!closed) onLine(line, at);
    });
    for (;;) {
      const { value, done } = await reader.read();
      if (done || closed) return;
      feed(value, performance.now());
    }
  };
  read().then(lost, lost);

  return {
    close,
    send: async (command) => {
      if (closed) return;
      try {
        await writer.write(encodeCommand(command));
      } catch {
        lost();
      }
    },
  };
}

const asTriggerPort = (port: SerialPortLike): TriggerPort => ({
  open: (handlers) => openSerialLink(port, handlers),
  openHelp: 'Couldn’t open the port. Close the trainer page, Serial Monitor or anything else using it, then try again.',
});

/** The box as a serial port (Web Serial); null where the browser has none. */
export function serialTransport(): TriggerTransport | null {
  const serial = (navigator as Navigator & { serial?: SerialLike }).serial;
  if (!serial) return null;
  return {
    label: 'serial port',
    request: async () => asTriggerPort(await serial.requestPort()),
    known: async () => (await serial.getPorts()).map(asTriggerPort),
  };
}
