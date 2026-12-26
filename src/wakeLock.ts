let wanted = false;
let lock: WakeLockSentinel | null = null;

async function acquire(): Promise<void> {
  if (!wanted || lock || document.visibilityState !== 'visible') return;
  try {
    const got = await navigator.wakeLock.request('screen');
    if (!wanted || lock) {
      await got.release();
      return;
    }
    lock = got;
    // The browser releases it when the page is hidden.
    got.addEventListener('release', () => {
      if (lock === got) lock = null;
    });
  } catch {
    // Unsupported or refused (e.g. low battery): the screen may sleep.
  }
}

/** Keeps the screen on while `on`: a phone would otherwise sleep mid-session, untouched. */
export function keepAwake(on: boolean): void {
  wanted = on;
  if (on) void acquire();
  else void lock?.release().catch(() => undefined);
}

document.addEventListener('visibilitychange', () => void acquire());
