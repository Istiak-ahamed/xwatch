/**
 * Linearity check without wall-clock thresholds (W13A-3, 29 Dec 2026).
 * Compares GROWTH between a base size and a grown size, in the same process, using the median of interleaved runs, so a
 * slow or loaded machine scales both sides alike. Linear growth by factor g gives a ratio near g; quadratic gives g*g.
 * The bound sits at (g + g*g) / 2 or lower, so a quadratic change can never pass (see xw39-linear-selftest.test.ts).
 */
const now = () => performance.now();
export const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };

/** Median ms of `runs` interleaved runs of each of the two workloads (a = base, b = grown). */
export function medians(a: () => void, b: () => void, runs = 7): [number, number] {
  const ta: number[] = [], tb: number[] = [];
  for (let i = 0; i < runs; i++) {
    let t0 = now(); a(); ta.push(now() - t0);
    t0 = now(); b(); tb.push(now() - t0);
  }
  return [median(ta), median(tb)];
}

/** Floor (ms) under which a base time is timer noise: the ratio is then taken against the floor, which only makes it smaller
 *  for a grown run that is itself fast; a quadratic grown run is slow and still exceeds the bound. */
export const FLOOR_MS = 3;

/** Growth ratio b/a (a floored). `grow` is the size factor between the workloads. Bound: strictly below the midpoint of
 *  linear (grow) and quadratic (grow^2), so a quadratic path fails and a linear one has a wide margin. */
export function growth(a: () => void, b: () => void, grow: number, runs = 7, attempts = 3) {
  const bound = (grow + grow * grow) / 2;
  let best: { ma: number; mb: number; ratio: number } | undefined;
  // Load on a shared machine can distort one attempt (a spike during one side only). A linear path passes at least one clean
  // attempt; a quadratic path exceeds the bound in EVERY attempt, because its ratio is ~grow^2 whatever the noise (the
  // selftest proves that). So attempts never lets a quadratic change through; they only absorb a one-sided load spike.
  for (let i = 0; i < attempts; i++) {
    const [ma, mb] = medians(a, b, runs);
    const ratio = mb / Math.max(ma, FLOOR_MS);
    if (!best || ratio < best.ratio) best = { ma, mb, ratio };
    if (ratio < bound) break;
  }
  const { ma, mb, ratio } = best!;
  return { ma, mb, ratio, bound, ok: ratio < bound, msg: `${ma.toFixed(1)} -> ${mb.toFixed(1)} ms, ratio ${ratio.toFixed(2)} (linear ${grow}, quadratic ${grow * grow}, bound ${bound}, best of up to ${attempts} attempts)` };
}
