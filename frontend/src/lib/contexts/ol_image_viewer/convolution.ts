export const MAX_FILTERS = 6;
export const KERNEL_SIZES = [3, 5, 7] as const;

export type KernelSize = (typeof KERNEL_SIZES)[number];
export type ConvSpace = "srgb" | "linear";

export interface ConvStep {
  id: string;
  name: string;
  enabled: boolean;
  size: KernelSize;
  weights: number[];
  normalise: boolean;
  bias: number;
  amount: number;
  encodeIn: boolean;
  decodeOut: boolean;
  abs: boolean;
}

export type ConvFilter = ConvStep;

export interface ConvSnapshot {
  key: string;
  space: ConvSpace;
  steps: ConvStep[];
}

export interface ConvPreset {
  id: string;
  group: string;
  name: string;
  size: KernelSize;
  weights: number[];
  normalise: boolean;
  bias: number;
  amount: number;
  abs: boolean;
}

function gaussianKernel(size: KernelSize, sigma: number): number[] {
  const r = (size - 1) / 2;
  const out: number[] = [];
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) {
      out.push(Math.exp(-(x * x + y * y) / (2 * sigma * sigma)));
    }
  }
  return out;
}

export const CONV_PRESETS: readonly ConvPreset[] = [
  {
    id: "sharpen-3x3",
    group: "Sharpen",
    name: "Sharpen 3×3",
    size: 3,
    weights: [0, -1, 0, -1, 5, -1, 0, -1, 0],
    normalise: true,
    bias: 0,
    amount: 0.5,
    abs: false,
  },
  {
    id: "sharpen-strong-3x3",
    group: "Sharpen",
    name: "Strong Sharpen 3×3",
    size: 3,
    weights: [-1, -1, -1, -1, 9, -1, -1, -1, -1],
    normalise: true,
    bias: 0,
    amount: 0.45,
    abs: false,
  },
  {
    id: "unsharp-5x5",
    group: "Sharpen",
    name: "High-Pass 5×5",
    size: 5,
    weights: [
      -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, 24, -1, -1, -1, -1, -1,
      -1, -1, -1, -1, -1, -1, -1,
    ],
    normalise: false,
    bias: 0.5,
    amount: 0.4,
    abs: false,
  },
  {
    id: "gaussian-3x3",
    group: "Blur",
    name: "Gaussian Blur 3×3",
    size: 3,
    weights: [1, 2, 1, 2, 4, 2, 1, 2, 1],
    normalise: true,
    bias: 0,
    amount: 1,
    abs: false,
  },
  {
    id: "gaussian-5x5",
    group: "Blur",
    name: "Gaussian Blur 5×5",
    size: 5,
    weights: gaussianKernel(5, 1.2),
    normalise: true,
    bias: 0,
    amount: 1,
    abs: false,
  },
  {
    id: "gaussian-7x7",
    group: "Blur",
    name: "Gaussian Blur 7×7",
    size: 7,
    weights: gaussianKernel(7, 1.8),
    normalise: true,
    bias: 0,
    amount: 1,
    abs: false,
  },
  {
    id: "box-3x3",
    group: "Blur",
    name: "Box Blur 3×3",
    size: 3,
    weights: Array(9).fill(1),
    normalise: true,
    bias: 0,
    amount: 1,
    abs: false,
  },
  {
    id: "box-5x5",
    group: "Blur",
    name: "Box Blur 5×5",
    size: 5,
    weights: Array(25).fill(1),
    normalise: true,
    bias: 0,
    amount: 1,
    abs: false,
  },
  {
    id: "edge-laplacian",
    group: "Edges",
    name: "Laplacian 3×3",
    size: 3,
    weights: [-1, -1, -1, -1, 8, -1, -1, -1, -1],
    normalise: false,
    bias: 0,
    amount: 1,
    abs: true,
  },
  {
    id: "sobel-x",
    group: "Edges",
    name: "Sobel X",
    size: 3,
    weights: [-1, 0, 1, -2, 0, 2, -1, 0, 1],
    normalise: false,
    bias: 0,
    amount: 1,
    abs: true,
  },
  {
    id: "sobel-y",
    group: "Edges",
    name: "Sobel Y",
    size: 3,
    weights: [-1, -2, -1, 0, 0, 0, 1, 2, 1],
    normalise: false,
    bias: 0,
    amount: 1,
    abs: true,
  },
  {
    id: "log-5x5",
    group: "Edges",
    name: "LoG 5×5",
    size: 5,
    weights: [
      0, 0, -1, 0, 0, 0, -1, -2, -1, 0, -1, -2, 16, -2, -1, 0, -1, -2, -1, 0, 0,
      0, -1, 0, 0,
    ],
    normalise: false,
    bias: 0,
    amount: 0.6,
    abs: true,
  },
  {
    id: "emboss",
    group: "Relief",
    name: "Emboss 3×3",
    size: 3,
    weights: [-2, -1, 0, -1, 1, 1, 0, 1, 2],
    normalise: false,
    bias: 0.5,
    amount: 1,
    abs: false,
  },
  {
    id: "ridge-3x3",
    group: "Relief",
    name: "Ridge 3×3",
    size: 3,
    weights: [0, -1, 0, -1, 4, -1, 0, -1, 0],
    normalise: false,
    bias: 0,
    amount: 1,
    abs: true,
  },
] as const;

export const PRESET_GROUPS: readonly {
  label: string;
  presets: readonly ConvPreset[];
}[] = Array.from(new Set(CONV_PRESETS.map((p) => p.group))).map((label) => ({
  label,
  presets: CONV_PRESETS.filter((p) => p.group === label),
}));

export function kernelSum(weights: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < weights.length; i++) sum += weights[i];
  return sum;
}

export function kernelDivisor(
  weights: readonly number[],
  normalise: boolean,
): number {
  if (!normalise) return 1;
  const sum = kernelSum(weights);
  return Math.abs(sum) > 1e-6 ? sum : 1;
}

export function effectiveWeights(
  step: Pick<ConvStep, "weights" | "normalise">,
): number[] {
  const div = kernelDivisor(step.weights, step.normalise);
  if (div === 1) return step.weights;
  return step.weights.map((w) => w / div);
}

export function identityKernel(size: KernelSize): number[] {
  const out = Array(size * size).fill(0);
  out[(out.length - 1) / 2] = 1;
  return out;
}

export function resizeKernel(
  weights: readonly number[],
  oldSize: number,
  newSize: KernelSize,
): number[] {
  if (oldSize === newSize) return [...weights];
  const out = Array(newSize * newSize).fill(0);
  const oldR = (oldSize - 1) / 2;
  const newR = (newSize - 1) / 2;
  for (let y = 0; y < newSize; y++) {
    for (let x = 0; x < newSize; x++) {
      const ox = x - newR + oldR;
      const oy = y - newR + oldR;
      if (ox >= 0 && ox < oldSize && oy >= 0 && oy < oldSize) {
        out[y * newSize + x] = weights[oy * oldSize + ox] ?? 0;
      }
    }
  }
  return out;
}

export function createConvStepFromPreset(
  presetId: string,
  space: ConvSpace = "srgb",
): ConvStep {
  const preset = CONV_PRESETS.find((p) => p.id === presetId) ?? CONV_PRESETS[0];
  const isSrgb = space === "srgb";
  return {
    id: crypto.randomUUID(),
    name: preset.name,
    enabled: true,
    size: preset.size,
    weights: [...preset.weights],
    normalise: preset.normalise,
    bias: preset.bias,
    amount: preset.amount,
    encodeIn: isSrgb,
    decodeOut: isSrgb,
    abs: preset.abs,
  };
}

export function createCustomConvStep(
  size: KernelSize = 3,
  space: ConvSpace = "srgb",
): ConvStep {
  const isSrgb = space === "srgb";
  return {
    id: crypto.randomUUID(),
    name: `Custom ${size}×${size}`,
    enabled: true,
    size,
    weights: identityKernel(size),
    normalise: true,
    bias: 0,
    amount: 1,
    encodeIn: isSrgb,
    decodeOut: isSrgb,
    abs: false,
  };
}

/**
 * Builds a snapshot containing only enabled steps.
 * Changing `key` triggers shader pass rebuild; changing weights/normalise/bias/amount alone
 * only updates GPU uniforms with zero shader recompilation.
 */
export function buildConvSnapshot(
  steps: readonly ConvStep[],
  space: ConvSpace = "srgb",
): ConvSnapshot {
  const enabled = steps.filter((s) => s.enabled);
  const key =
    `${space}|` + enabled.map((s) => `${s.size}:${s.abs ? 1 : 0}`).join("|");
  return { key, space, steps: enabled };
}

export const EMPTY_CONV_SNAPSHOT: ConvSnapshot = {
  key: "srgb|",
  space: "srgb",
  steps: [],
};
