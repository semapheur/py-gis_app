/**
 * Sigmoidal contrast transfer curve matching the TSL shader Pass B equation.
 */
export const AMOUNT_MAX = 20;
export const MID_MIN = 0.05;
export const MID_MAX = 0.95;
export const OFF_BELOW = 0.01;

function logistic(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function sigmoidCurve(x: number, amount: number, mid: number): number {
  if (amount < OFF_BELOW) return Math.min(1, Math.max(0, x));
  const lo = logistic(-amount * mid);
  const hi = logistic(amount * (1 - mid));
  const denom = Math.max(hi - lo, 1e-6);
  const v = (logistic(amount * (x - mid)) - lo) / denom;
  return Math.min(1, Math.max(0, v));
}
