export type Interpolation =
  | "nearest"
  | "bilinear"
  | "catmull-rom"
  | "mitchell"
  | "bspline"
  | "lanczos2"
  | "lanczos3";

export interface InterpolationOption {
  value: Interpolation;
  label: string;
  description: string;
}

export const INTERPOLATION_OPTIONS: readonly InterpolationOption[] = [
  {
    value: "nearest",
    label: "Nearest Neighbor",
    description: "Crisp unblended pixel centers (fastest)",
  },
  {
    value: "bilinear",
    label: "Bilinear (Hardware)",
    description: "Smooth 2×2 hardware texture filtering",
  },
  {
    value: "catmull-rom",
    label: "Catmull-Rom",
    description: "Sharp 4×4 cubic spline (Mitchell-Netravali B=0, C=0.5)",
  },
  {
    value: "mitchell",
    label: "Mitchell-Netravali",
    description: "Balanced 4×4 cubic (B=1/3, C=1/3)",
  },
  {
    value: "bspline",
    label: "Cubic B-Spline",
    description: "Soft ringing-free 4×4 smoothing (B=1, C=0)",
  },
  {
    value: "lanczos2",
    label: "Lanczos-2",
    description: "Sharp 4×4 windowed sinc resampling",
  },
  {
    value: "lanczos3",
    label: "Lanczos-3",
    description: "High-acuity 6×6 windowed sinc resampling",
  },
] as const;

export const DEFAULT_INTERPOLATION: Interpolation = "bilinear";
