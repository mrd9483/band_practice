/** The USB-serial chips the app can drive itself, set to 115200 baud (BAUD), 8N1. */

export interface UsbId {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string | null;
}

/** Vendor requests to the chip. */
export interface ChipControl {
  out(request: number, value: number, index?: number): Promise<void>;
  in(request: number, length: number): Promise<DataView | undefined>;
}

export interface UsbChip {
  matches(id: UsbId): boolean;
  /** Status bytes the chip puts in front of every packet. */
  readonly headerBytes: number;
  /** Sets speed and format, then switches DTR off and on, which resets the Nano. */
  start(control: ChipControl): Promise<void>;
}

/** How long DTR stays off for a reset. */
const RESET_MS = 50;
const resetPause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, RESET_MS));

/** WCH CH340 / CH341. Commands as in Linux's drivers/usb/serial/ch341.c. */
const CH340: UsbChip = {
  matches: (d) => d.vendorId === 0x1a86 && [0x7523, 0x5523, 0x7522].includes(d.productId),
  headerBytes: 0,
  start: async (control) => {
    const version = (await control.in(0x5f, 2))?.getUint8(0) ?? 0;
    await control.out(0xa1, 0);
    // Divisor 0xCC, prescaler 3. Bit 7: send data on at once instead of collecting 32 bytes
    // (chips up to version 0x27 lack it).
    await control.out(0x9a, 0x1312, version > 0x27 ? 0xcc83 : 0xcc03);
    // Receive and transmit on, 8N1.
    if (version >= 0x30) await control.out(0x9a, 0x2518, 0xc3);
    // DTR and RTS, which the chip takes inverted.
    await control.out(0xa4, 0xffff);
    await resetPause();
    await control.out(0xa4, 0xffff & ~0x60);
  },
};

/** FTDI FT232R and FT-X. Commands as in Linux's drivers/usb/serial/ftdi_sio.{h,c}. */
const FTDI: UsbChip = {
  matches: (d) => d.vendorId === 0x0403 && [0x6001, 0x6015].includes(d.productId),
  headerBytes: 2,
  start: async (control) => {
    await control.out(0, 0); // reset
    await control.out(3, 26); // 3 MHz / 26
    await control.out(4, 8); // 8N1
    await control.out(2, 0); // no flow control
    // The chip holds data back for up to 16 ms. Send it on at every line end, else after 4 ms.
    await control.out(6, 0x100 | 0x0a);
    await control.out(9, 4);
    await control.out(1, 0x0300); // DTR and RTS off
    await resetPause();
    await control.out(1, 0x0303); // DTR and RTS on
  },
};

export const chipFor = (id: UsbId): UsbChip | null => [CH340, FTDI].find((c) => c.matches(id)) ?? null;

/** A device's name and ID as usually written, e.g. "FT232R USB UART (0403:6001)". */
export function describeUsb(d: UsbId): string {
  const hex = (n: number): string => n.toString(16).padStart(4, '0');
  return `${d.productName?.trim() || 'USB device'} (${hex(d.vendorId)}:${hex(d.productId)})`;
}
