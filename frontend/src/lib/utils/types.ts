import type { Component } from "svelte";

import type {
  AttributeId,
  ImageId,
  SchemaId,
  ClassificationId,
  ReleasabilityId,
  TableName,
} from "#lib/utils/brand.js";
import type { IColumnConfig } from "@svar-ui/svelte-grid";

export type NonNull<T> = {
  [K in keyof T]-?: NonNullable<T[K]>;
};

export type ComponentExports<TComponent extends Component<any, any>> =
  TComponent extends Component<any, infer TExports> ? TExports : never;

export interface BandStatistics {
  data_type: string;
  color_interpretation: string;
  min: number;
  max: number;
  mean: number;
  stddev: number;
}

export interface ImageInfo {
  id: ImageId;
  filename: string;
  datetime_collected: number;
  classification: string;
  image_type: "grd" | "pan" | "ms" | "slc";
  band_statistics: BandStatistics[];
  has_rpc?: boolean;
  sensor_type?: "eo" | "sar";
  look_angle?: number;
  azimuth_angle?: number;
}

export interface ImageMetadata extends ImageInfo {
  catalog: number;
  relative_path: string;
  filetype: string;
  datetime_collected: number;
  sensor_name: string;
  sensor_type: "eo" | "sar";
  footprint: GeoJSON.Polygon;
  look_angle: number;
  azimuth_angle: number;
  ground_sample_distance_row: number;
  ground_sample_distance_col: number;
  interpretation_rating: number;
  coverage: number;
}

export interface ImagePreviewInfo {
  filename: string;
  polygon: GeoJSON.Polygon;
  azimuth_angle: number;
  look_angle: number;
}

export interface NoiseParams {
  type: "ABSOLUTE" | "RELATIVE";
  poly: number[][];
}

export interface RadiometricParams {
  noise: NoiseParams;
  sigma0: number[][];
}

export interface SelectOption<T = string> {
  label: string;
  value: T;
}

export interface UnitOption extends SelectOption<string> {
  factor: number;
}

export interface AttributeValue {
  id: string;
  label: string;
}

export interface SchemaBaseData {
  id: SchemaId;
  name: string;
}

export interface SchemaData extends SchemaBaseData {
  description: string;
}

export interface SchemaDataOption {
  label: string;
  value: SchemaBaseData;
}

export type AttributeData = {
  id: AttributeId;
  schema: SchemaBaseData;
  name: string;
  description: string;
};

export interface TableNameLabel {
  name: TableName;
  label: string;
}

export interface SecurityData {
  id: ClassificationId | ReleasabilityId;
  name: string;
  level: number;
  ordering: number;
}

export interface AngleRange {
  start: number;
  end: number;
}

export interface ColumnDefinition {
  id: string;
  label?: string;
  sortable?: boolean;
  filterable?: boolean;
}

export type DataGridEditor =
  "number" | "select" | "text" | "textarea" | "multi-autocomplete";

export interface DataGridColumn extends IColumnConfig {
  id: string;
  header: string;
  editor: DataGridEditor;
  sort?: true;
  flexgrow?: number;
  required: boolean;
  validate?: (input: unknown) => Promise<boolean>;
  unique?: boolean;
  selectOptions?: SelectOption[];
  fetchOptions?: (query: string) => SelectOption[];
}
