import {
  createDefaultEquipmentData,
  equipmentRequiredFields,
  isEquipmentValid,
  type EquipmentData,
} from "#lib/schemas/equipment_annotation.js";
import {
  createDefaultPersonnelData,
  isPersonnelValid,
  type PersonnelData,
  type ValidPersonnelPointData,
  type ValidPersonnelPolygonData,
} from "#lib/schemas/personnel_annotation.js";
import { getContext, setContext } from "svelte";

export const annotateTabs = [
  { name: "Equipment", value: "equipment" },
  { name: "Personnel", value: "personnel" },
  { name: "Activity", value: "activity" },
] as const;
export type AnnotateForm = (typeof annotateTabs)[number]["value"];

export const annotateGeometryByForm = {
  equipment: [
    { label: "Point", value: "Point" },
    { label: "Polygon", value: "Polygon" },
  ],
  personnel: [
    { label: "Point", value: "Point" },
    { label: "Polygon", value: "Polygon" },
  ],
  activity: [
    { label: "Polygon", value: "Polygon" },
    { label: "MultiPolygon", value: "MultiPolygon" },
  ],
} as const;

type AnnotateGeometryOptions = typeof annotateGeometryByForm;
export type AnnotateGeometry<F extends keyof AnnotateGeometryOptions> =
  AnnotateGeometryOptions[F][number]["value"];

export interface ActivityData {
  summary: string;
  type: string;
  observed: string;
  comment: string;
}

type MultiAttributeField = "modification" | "camoflage" | "alternatives";
type NumericField = "heading" | "speed";

export type ValidEquipmentData = {
  [
    K in keyof EquipmentData as Exclude<K, MultiAttributeField | NumericField>
  ]-?: NonNullable<EquipmentData[K]>;
} & Pick<EquipmentData, MultiAttributeField | NumericField>;

interface AttributeMetaData {
  createdByUserId: string;
  createdAtTimestamp: number;
  modifiedByUserId: string;
  modifiedAtTimestamp: number;
}

export interface AnnotationBaseInfo {
  id: string;
  geometry: GeoJSON.Point | GeoJSON.Polygon;
  label: string;
  data: EquipmentData;
}

export interface AnnotationInfo extends AnnotationBaseInfo {
  metaData: AttributeMetaData;
}

export interface GhostCollection {
  image_id: string;
  datetime: number;
  annotations: AnnotationBaseInfo[];
}

export const activityTypes = ["Maneuver"] as const;
export type ActivityType = Lowercase<(typeof activityTypes)[number]>;

const defaultLayer = "equipment";

export function formatAnnotationLabel(
  layer: AnnotateForm,
  geometry: string,
  data: unknown,
): string {
  switch (layer) {
    case "equipment": {
      const d = data as ValidEquipmentData;
      return `${d.equipment.label}\n${d.confidence.label}`;
    }
    case "personnel": {
      if (geometry === "Point") {
        const d = data as ValidPersonnelPointData;
        return `Pax\n${d.confidence.label}`;
      }
      if (geometry === "Polygon") {
        const d = data as ValidPersonnelPolygonData;
        return `Pax (${d.min_count}-${d.max_count})\n${d.confidence.label}`;
      }
      return "";
    }
    case "activity":
      return (data as ActivityData).type ?? "";
  }
}

export class AnnotateState {
  layer = $state<AnnotateForm>(defaultLayer);
  geometry = $state<AnnotateGeometry<AnnotateForm>>(
    annotateGeometryByForm[defaultLayer][0].value,
  );
  data = $state<EquipmentData | PersonnelData | ActivityData>(
    this.#createDefaultData(
      defaultLayer,
      annotateGeometryByForm[defaultLayer][0].value,
    ),
  );

  value = $derived.by(() => {
    if (this.layer === "equipment") {
      const d = this.data as EquipmentData;
      return {
        equipment: d.equipment?.id,
        confidence: d.confidence?.id,
        status: d.status?.id,
      };
    }
  });

  label = $derived(formatAnnotationLabel(this.layer, this.geometry, this.data));

  isValid = $derived.by(() => {
    switch (this.layer) {
      case "equipment":
        return isEquipmentValid(this.data as EquipmentData);
      case "personnel":
        return isPersonnelValid(this.data as PersonnelData, this.geometry);
      case "activity":
        return !!(this.data as ActivityData)?.type;
    }
  });

  geometryOptions = $derived(annotateGeometryByForm[this.layer]);

  constructor() {}

  setLayer(layer: AnnotateForm) {
    if (this.layer === layer) return;

    this.layer = layer;
    this.geometry = annotateGeometryByForm[layer][0].value;
    this.data = this.#createDefaultData(layer, this.geometry);
  }

  setGeometry(value: AnnotateGeometry<AnnotateForm>) {
    this.geometry = value;
    if (this.layer === "personnel") {
      this.data = this.#createDefaultData("personnel", value);
    }
  }

  setData(data: EquipmentData | PersonnelData | ActivityData) {
    this.data = data;
  }

  #createDefaultData(
    layer: AnnotateForm,
    geometry: AnnotateGeometry<AnnotateForm>,
  ): EquipmentData | PersonnelData | ActivityData {
    switch (layer) {
      case "equipment":
        return createDefaultEquipmentData();
      case "personnel":
        return (
          createDefaultPersonnelData(geometry as "Point" | "Polygon") ?? {
            confidence: null,
            affiliation: null,
          }
        );
      case "activity":
        return {
          type: "deployment",
          summary: "",
          observed: "",
          comment: "",
        } satisfies ActivityData;
    }
  }
}

const ANNOTATE_KEY = Symbol("ANNOTATE");

export function setAnnotateState() {
  const state = new AnnotateState();
  return setContext(ANNOTATE_KEY, state);
}

export function getAnnotateState() {
  const context = getContext<ReturnType<typeof setAnnotateState>>(ANNOTATE_KEY);
  if (!context) {
    throw new Error("getAnnotateState must be used within a provider");
  }
  return context;
}
