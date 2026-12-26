import { encodeCommand, lineReader, type LinkHandlers, type TriggerLink, type TriggerPort, type TriggerTransport } from './link';
import { chipFor, describeUsb, type UsbChip, type UsbId } from './usbChips';

/**
 * Drives the Nano's USB-serial chip over WebUSB. Android usually has no serial port for it, so
 * there the page talks to the chip itself.
 */

/** The part of WebUSB the app uses (TypeScript's DOM types don't include it). */
export interface UsbDeviceLike {
  readonly configuration: { interfaces: UsbInterfaceLike[] } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  controlTransferIn(setup: UsbSetup, length: number): Promise<UsbInResult>;
  controlTransferOut(setup: UsbSetup): Promise<{ status: string }>;
  transferIn(endpoint: number, length: number): Promise<UsbInResult>;
  transferOut(endpoint: number, data: BufferSource): Promise<{ status: string }>;
  clearHalt(direction: 'in' | 'out', endpoint: number): Promise<void>;
}
interface UsbInterfaceLike {
  interfaceNumber: number;
  alternate: { endpoints: Array<{ endpointNumber: number; direction: 'in' | 'out'; type: string; packetSize: number }> };
}
interface UsbSetup {
  requestType: 'vendor';
  recipient: 'device';
  request: number;
  value: number;
  index: number;
}
interface UsbInResult {
  status?: string;
  data?: DataView<ArrayBuffer>;
}
interface UsbLike {
  requestDevice(options: { filters: Array<{ vendorId: number; productId?: number }> }): Promise<ListedDevice>;
  getDevices(): Promise<ListedDevice[]>;
}
type ListedDevice = UsbDeviceLike & UsbId;
/** Reads kept waiting, so data arriving while one is handled isn't held up. */
const READS = 4;

export async function openUsb(device: UsbDeviceLike, chip: UsbChip, { onLine, onLost }: LinkHandlers): Promise<TriggerLink> {
  await device.open();
  let closed = false;
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    const face = device.configuration?.interfaces[0];
    const bulk = face?.alternate.endpoints.filter((e) => e.type === 'bulk') ?? [];
    const input = bulk.find((e) => e.direction === 'in');
    const output = bulk.find((e) => e.direction === 'out');
    if (!face || !input || !output) throw new Error('The device has no data endpoints.');
    await device.claimInterface(face.interfaceNumber);

    const setup = (request: number, value = 0, index = 0): UsbSetup => ({ requestType: 'vendor', recipient: 'device', request, value, index });
    await chip.start({
      in: async (request, length) => (await device.controlTransferIn(setup(request), length)).data,
      out: async (request, value, index) => {
        const { status } = await device.controlTransferOut(setup(request, value, index));
        if (status !== 'ok') throw new Error(`The USB chip refused command ${request}.`);
      },
    });

    const close = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      await device.close().catch(() => undefined);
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
      const next = (): Promise<{ result: UsbInResult; at: number }> => {
        const transfer = device.transferIn(input.endpointNumber, input.packetSize).then((result) => ({ result, at: performance.now() }));
        // Closing fails every waiting read; only the first one is awaited.
        transfer.catch(() => undefined);
        return transfer;
      };
      const waiting = Array.from({ length: READS }, next);
      while (!closed) {
        const { result, at } = await (waiting.shift() as ReturnType<typeof next>);
        if (closed) return;
        const { status, data } = result;
        if (status === 'stall') await device.clearHalt('in', input.endpointNumber);
        if (data && data.byteLength > chip.headerBytes) {
          feed(new DataView(data.buffer, data.byteOffset + chip.headerBytes, data.byteLength - chip.headerBytes), at);
        }
        waiting.push(next());
      }
    };
    read().then(lost, lost);

    return {
      close,
      send: async (text) => {
        if (closed) return;
        try {
          await device.transferOut(output.endpointNumber, encodeCommand(text));
        } catch {
          lost();
        }
      },
    };
  } catch (err) {
    await device.close().catch(() => undefined);
    throw err;
  }
}

/**
 * The box as a bare USB device (WebUSB); null where the browser has none. `onOpenFailed`: the
 * device couldn't be opened, e.g. because the system uses it as a serial port.
 */
export function usbTransport(onOpenFailed: () => void): TriggerTransport | null {
  const usb = (navigator as Navigator & { usb?: UsbLike }).usb;
  if (!usb) return null;
  const asTriggerPort = (device: UsbDeviceLike, chip: UsbChip): TriggerPort => ({
    open: async (handlers) => {
      try {
        return await openUsb(device, chip, handlers);
      } catch (err) {
        onOpenFailed();
        throw err;
      }
    },
    openHelp: 'Couldn’t open the box. Unplug it, plug it back in, then connect again and allow USB access.',
  });
  return {
    label: 'USB',
    request: async () => {
      // No filter: a box with another chip should be named, not missing from the list.
      const device = await usb.requestDevice({ filters: [] });
      const chip = chipFor(device);
      if (!chip) throw new Error(`The app can’t use this USB chip yet: ${describeUsb(device)}.`);
      return asTriggerPort(device, chip);
    },
    known: async () =>
      (await usb.getDevices()).flatMap((device) => {
        const chip = chipFor(device);
        return chip ? [asTriggerPort(device, chip)] : [];
      }),
  };
}
