// Deliberate notification Test sound (UX3 §25): one short local tone,
// played only from an explicit user action. No audio asset, no network,
// no microphone. System mute stays effective (WebAudio honors it); OS+app
// double sound is impossible by construction — banners use the OS sound
// path (or silence), this tone never accompanies a real agent event.

export const TEST_TONE_SPEC = {
  frequencyHz: 440,
  durationMs: 150,
  peakGain: 0.2,
} as const;

/** Bounds the Test action: short, quiet, finite. */
export function isTestToneValid(spec: {
  frequencyHz: number; durationMs: number; peakGain: number;
}): boolean {
  return Number.isFinite(spec.frequencyHz) && spec.frequencyHz >= 110 && spec.frequencyHz <= 1760 &&
    Number.isInteger(spec.durationMs) && spec.durationMs >= 50 && spec.durationMs <= 500 &&
    spec.peakGain > 0 && spec.peakGain <= 0.5;
}

/**
 * Play the bounded test tone. Returns false (never throws) when audio is
 * unavailable — SSR, offline renderers, or blocked autoplay — so the
 * caller can say so honestly instead of claiming a sound played.
 */
export function playTestTone(): boolean {
  if (!isTestToneValid(TEST_TONE_SPEC)) {
    return false;
  }
  try {
    const Ctor = (globalThis as unknown as {
      AudioContext?: new () => {
        readonly state: string;
        readonly currentTime: number;
        readonly destination: unknown;
        createOscillator(): {
          type: string; frequency: { value: number };
          connect(n: unknown): void; start(): void; stop(t: number): void;
        };
        createGain(): { gain: { value: number }; connect(n: unknown): void };
        resume(): Promise<void>;
      };
    }).AudioContext;
    if (typeof Ctor !== 'function') {
      return false;
    }
    const ctx = new Ctor();
    void ctx.resume().catch(() => undefined);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = TEST_TONE_SPEC.frequencyHz;
    const gain = ctx.createGain();
    gain.gain.value = TEST_TONE_SPEC.peakGain;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + TEST_TONE_SPEC.durationMs / 1000);
    return true;
  } catch {
    return false;
  }
}
