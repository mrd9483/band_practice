import { describe, expect, it } from 'vitest';
import { openUsb, type UsbDeviceLike } from './usb';
import { chipFor, describeUsb, type UsbChip } from './usbChips';

const CH340 = chipFor({ vendorId: 0x1a86, productId: 0x7523 }) as UsbChip;
const FTDI = chipFor({ vendorId: 0x0403, productId: 0x6001 }) as UsbChip;

/** Like Chrome's results, which have getters on the prototype: copying one with `...` loses them. */
class InResult {
  readonly #data: DataView<ArrayBuffer>;
  constructor(bytes: Uint8Array<ArrayBuffer>) {
    this.#data = new DataView(bytes.buffer);
  }
  get status(): string {
    return 'ok';
  }
  get data(): DataView<ArrayBuffer> {
    return this.#data;
  }
}

/** A chip that records commands and delivers what the test feeds it. */
function fakeChip(version = 0x31, packetSize = 32, header: number[] = []) {
  const log: string[] = [];
  const reads: Array<{ resolve(r: InResult): void; reject(e: Error): void }> = [];
  const hex = (n: number): string => n.toString(16);
  const endpoint = (endpointNumber: number, direction: 'in' | 'out', type: string, size: number) => ({ endpointNumber, direction, type, packetSize: size });
  const device: UsbDeviceLike = {
    configuration: {
      interfaces: [
        { interfaceNumber: 0, alternate: { endpoints: [endpoint(1, 'in', 'interrupt', 8), endpoint(2, 'in', 'bulk', packetSize), endpoint(2, 'out', 'bulk', packetSize)] } },
      ],
    },
    open: async () => void log.push('open'),
    close: async () => {
      log.push('close');
      reads.splice(0).forEach((r) => r.reject(new Error('closed')));
    },
    selectConfiguration: async () => undefined,
    claimInterface: async (n) => void log.push(`claim ${n}`),
    controlTransferIn: async () => new InResult(Uint8Array.of(version, 0)),
    controlTransferOut: async (s) => {
      log.push(`${hex(s.request)} ${hex(s.value)} ${hex(s.index)}`);
      return { status: 'ok' };
    },
    transferIn: (n, length) => {
      expect([n, length]).toEqual([2, packetSize]);
      return new Promise((resolve, reject) => reads.push({ resolve, reject }));
    },
    transferOut: async (_n, data) => {
      log.push(`> ${new TextDecoder().decode(data).trim()}`);
      return { status: 'ok' };
    },
    clearHalt: async () => undefined,
  };
  const feed = (text: string): void => reads.shift()?.resolve(new InResult(Uint8Array.of(...header, ...new TextEncoder().encode(text))));
  const unplug = (): void => reads.splice(0).forEach((r) => r.reject(new Error('gone')));
  return { device, log, feed, unplug };
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe('USB IDs', () => {
  it('knows the chips it can drive and names a device by its ID', () => {
    expect(CH340).not.toBe(FTDI);
    expect(chipFor({ vendorId: 0x1a86, productId: 0x55d4 })).toBeNull();
    expect(describeUsb({ vendorId: 0x403, productId: 0x6001, productName: 'FT232R' })).toBe('FT232R (0403:6001)');
    expect(describeUsb({ vendorId: 0x1a86, productId: 0x7523 })).toBe('USB device (1a86:7523)');
  });
});

describe('openUsb', () => {
  it('sets a CH340 to 115200 8N1 and pulses DTR as the Linux driver does', async () => {
    const { device, log } = fakeChip();
    await openUsb(device, CH340, { onLine: () => undefined, onLost: () => undefined });
    expect(log).toEqual(['open', 'claim 0', 'a1 0 0', '9a 1312 cc83', '9a 2518 c3', 'a4 ffff 0', 'a4 ff9f 0']);
  });

  it('joins lines split across packets, in order, and sends commands', async () => {
    const { device, log, feed } = fakeChip();
    const lines: string[] = [];
    const link = await openUsb(device, CH340, { onLine: (l) => lines.push(l.trim()), onLost: () => undefined });
    ['E,1\r\nE,', '2\r\nH,12', '34,150,-1,0\r\n', 'E,3\r\n'].forEach(feed);
    await settle();
    feed('E,4\r\n'); // a read queued after the first ones were used up
    await settle();
    expect(lines).toEqual(['E,1', 'E,2', 'H,1234,150,-1,0', 'E,3', 'E,4']);
    await link.send('t30');
    expect(log.at(-1)).toBe('> t30');
  });

  it('reports an unplugged box once, and a closed one not at all', async () => {
    for (const unplugged of [true, false]) {
      const { device, unplug } = fakeChip();
      let lost = 0;
      const link = await openUsb(device, CH340, { onLine: () => undefined, onLost: () => lost++ });
      if (unplugged) unplug();
      else await link.close();
      await settle();
      expect(lost).toBe(unplugged ? 1 : 0);
    }
  });

  it('closes the device when it can’t be claimed', async () => {
    const { device, log } = fakeChip();
    device.claimInterface = () => Promise.reject(new Error('busy'));
    await expect(openUsb(device, CH340, { onLine: () => undefined, onLost: () => undefined })).rejects.toThrow('busy');
    expect(log).toEqual(['open', 'close']);
  });

  it('sets up an FTDI chip and drops the status bytes from each packet', async () => {
    const { device, log, feed } = fakeChip(0, 64, [0x01, 0x60]);
    const lines: string[] = [];
    await openUsb(device, FTDI, { onLine: (l) => lines.push(l.trim()), onLost: () => undefined });
    // 115200 is divisor 26; 0x10a sends data on at every line end.
    expect(log.slice(2)).toEqual(['0 0 0', '3 1a 0', '4 8 0', '2 0 0', '6 10a 0', '9 4 0', '1 300 0', '1 303 0']);
    ['', 'E,1\r\nH,12', '', '34,150,-1,0\r\n'].forEach(feed);
    await settle();
    expect(lines).toEqual(['E,1', 'H,1234,150,-1,0']);
  });
});
