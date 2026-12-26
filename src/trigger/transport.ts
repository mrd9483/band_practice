import { usbTransport } from './usb';
import type { TriggerTransport } from './link';
import { serialTransport } from './serial';

export const isAndroid = (): boolean => /Android/.test(navigator.userAgent);

let usbFailed = false;

/**
 * How to reach the box here; null when the browser can't. Computers have a driver that makes it
 * a serial port. Android usually hasn't, so USB comes first there; where USB can't open the box
 * because the system did claim it, the next try uses the serial port.
 */
export function triggerTransport(): TriggerTransport | null {
  if (!isAndroid()) return serialTransport();
  const usb = usbTransport(() => {
    usbFailed = true;
  });
  const serial = serialTransport();
  return usbFailed ? (serial ?? usb) : (usb ?? serial);
}
