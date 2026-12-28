let tones: OscillatorNode[] = [];

export function stopTones(): void {
  for (const tone of tones) tone.stop();
  tones = [];
}

/** Plays a note for `ms`, `delayMs` from now. */
export function playTone(ctx: AudioContext, midi: number, ms: number, delayMs = 0): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const start = ctx.currentTime + Math.max(0, delayMs) / 1000;
  const length = ms / 1000;
  const end = start + length;
  osc.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(7), new Float32Array([0, 1, 0.6, 0.4, 0.25, 0.12, 0.06])));
  osc.frequency.value = 440 * 2 ** ((midi - 69) / 12);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(0.35, start + Math.min(0.04, length / 4));
  gain.gain.setValueAtTime(0.35, end - Math.min(0.2, length / 3));
  gain.gain.linearRampToValueAtTime(0, end);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(end + 0.05);
  osc.addEventListener('ended', () => {
    tones = tones.filter((t) => t !== osc);
  });
  tones.push(osc);
}
