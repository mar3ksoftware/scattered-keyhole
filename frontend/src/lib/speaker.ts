// ── Active-speaker analysis (Item 13, decision 5) ─────────────────────
// Client-side only: nothing about speaking ever reaches the wire. Mesh web
// uses a WebAudio AnalyserNode per remote stream; SFU rooms read LiveKit's
// own audio levels. The pure helpers below carry the unit tests.

export const SPEAKER_LEVEL_THRESHOLD = 0.08;

// Levels arrive 0..1 from both sources; hysteresis-free threshold is fine
// for a ring because the sampler already smooths bursts.
export function isSpeakingLevel(
  level: number,
  threshold: number = SPEAKER_LEVEL_THRESHOLD,
): boolean {
  return Number.isFinite(level) && level >= threshold;
}

// Highest-level speaker above the threshold wins; ties resolve to nobody
// (a tie means nobody clearly holds the floor). Accepts a plain record or
// a Map — the mesh controller keeps levels in a Map, SFU levels arrive as
// a record.
export function pickActiveSpeaker(
  levels: Readonly<Record<string, number>> | ReadonlyMap<string, number>,
  threshold: number = SPEAKER_LEVEL_THRESHOLD,
): string | null {
  const entries: ReadonlyArray<readonly [string, number]> =
    levels instanceof Map ? [...levels.entries()] : Object.entries(levels);
  let best: string | null = null;
  let bestLevel = threshold;
  let tie = false;
  for (const [userId, level] of entries) {
    if (!isSpeakingLevel(level, threshold)) continue;
    if (level > bestLevel) {
      best = userId;
      bestLevel = level;
      tie = false;
    } else if (level === bestLevel && best !== null) {
      tie = true;
    }
  }
  return tie ? null : best;
}

export type SpeakerWatch = {
  readonly stop: () => void;
};

// Analyser over one remote MediaStream. Returns null when WebAudio is
// unavailable (node tests, exotic embeds) — callers treat that as "no
// ring" rather than an error.
export function watchSpeakerLevel(
  stream: MediaStream,
  onLevel: (level: number) => void,
): SpeakerWatch | null {
  const AudioCtor =
    typeof window !== 'undefined'
      ? (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;
  if (AudioCtor === undefined) return null;
  try {
    const context = new AudioCtor();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const bins = new Uint8Array(analyser.frequencyBinCount);
    let raf = 0;
    let stopped = false;
    const tick = (): void => {
      if (stopped) return;
      analyser.getByteFrequencyData(bins);
      let sum = 0;
      for (const value of bins) sum += value;
      // Average bin energy normalised to 0..1.
      onLevel(bins.length === 0 ? 0 : sum / bins.length / 255);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return {
      stop: () => {
        stopped = true;
        cancelAnimationFrame(raf);
        try {
          source.disconnect();
          analyser.disconnect();
        } catch {}
        void context.close().catch(() => {});
      },
    };
  } catch {
    return null;
  }
}
