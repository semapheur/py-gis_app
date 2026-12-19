import { getContext, setContext } from "svelte";
import { encode } from "@msgpack/msgpack";
import Map from "ol/Map";
import View from "ol/View";
import { transform, transformExtent } from "ol/proj";
import { fromUrl } from "geotiff";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import WebGLVectorLayer from "ol/layer/WebGLVector";
import GeoTIFF from "ol/source/GeoTIFF";
import { unByKey } from "ol/Observable";
import type { EventsKey } from "ol/events";
import {
  DragBox,
  DragRotate,
  Draw,
  Modify,
  Select,
  Translate,
} from "ol/interaction";
import Collection from "ol/Collection";
import Feature from "ol/Feature";
import {
  Geometry,
  SimpleGeometry,
  Point,
  LineString,
  Polygon,
  MultiPolygon,
} from "ol/geom";
import {
  containsCoordinate,
  createEmpty,
  extend,
  type Extent,
} from "ol/extent";
import { fromExtent } from "ol/geom/Polygon";
import {
  pointerMove,
  platformModifierKeyOnly,
  shiftKeyOnly,
  primaryAction,
  mouseOnly,
} from "ol/events/condition";
import { Style } from "ol/style";
import WKT from "ol/format/WKT";
import GeoJSON from "ol/format/GeoJSON";
import { type Coordinate, toStringHDMS } from "ol/coordinate";

import {
  type InteractionMode,
  type InteractionSet,
  type MeasurementType,
} from "#lib/contexts/ol_image_viewer/state.svelte.js";
import {
  styleText,
  styleMeasurement,
  styleAnnotationLabel,
  equipmentStyle,
  ghostStyle,
  areaStyle,
  activityStyle,
  defaultEnhancement,
  type Enhancement,
  formatArea,
  formatLength,
  styleSearchMarker,
  styleAreaLabel,
} from "#lib/contexts/ol_image_viewer/styling.js";
import { BandStretchManager } from "#lib/contexts/ol_image_viewer/bandstretch_manager.svelte.js";
import { TslPipeline } from "#lib/contexts/ol_image_viewer/tsl_pipeline.js";
import { TslRasterLayer } from "#lib/contexts/ol_image_viewer/tsl_raster_layer.js";
import {
  BackendRpcCoordinateClient,
  createPixelProjection,
  detectHasRpc,
  imagePixelToOlCoord,
  type CoordinateSpaceMode,
  type RpcCoordinateClient,
} from "#lib/contexts/ol_image_viewer/coord_space.js";
import { vertexStyle } from "#lib/utils/ol_styles.js";
import {
  type AnnotateForm,
  type AnnotateState,
  type AnnotationInfo,
  type ActivityData,
  type AnnotationBaseInfo,
  type ValidEquipmentData,
  formatAnnotationLabel,
} from "#lib/contexts/annotate.svelte.js";
import { MGRS } from "#lib/utils/geo/mgrs.js";
import type { ImageId } from "#lib/utils/brand.js";
import type { AreaInfo } from "#lib/contexts/area_editor.svelte.js";
import type { ImageViewerOptions } from "#lib/contexts/common.svelte.js";
import {
  serializeEquipmentData,
  type EquipmentData,
} from "#lib/schemas/equipment_annotation.js";
import {
  serializePersonnelData,
  type PersonnelData,
} from "#lib/schemas/personnel_annotation.js";

export type ContextMenuFeatureType = "equipment" | "measurement" | "ghost";

export interface ContextMenuFeature {
  type: ContextMenuFeatureType;
  features: Feature[];
  label: string;
}

export interface ContextMenuCoordinate {
  type: "coordinate";
  dms: string;
  mgrs: string;
  wkt: string;
}

export type ContextMenuItem = ContextMenuFeature | ContextMenuCoordinate;

interface ViewerInteractions {
  hover: Select;
  select: Select;
  modify: Modify;
  translate: Translate;
  draw: Draw | null;
  dragBox: DragBox | null;
}

interface ZoomOptions {
  padding?: [number, number, number, number];
  maxZoom?: number;
  duration?: number;
  sourceProjection?: string;
}

const serializers = {
  equipment: serializeEquipmentData,
  personnel: serializePersonnelData,
} as const;

export class ImageViewerController {
  #lifecycle = 0;
  #imageId: ImageId | null = null;
  #map: Map | null = null;
  #imageExtent: Extent | null = null;
  #imageHeight = 0;
  #maxZoomLevel: number = 0;
  #coordMode: CoordinateSpaceMode = "projected";
  #rpcClient: RpcCoordinateClient = new BackendRpcCoordinateClient();
  #bandStretch = $state<BandStretchManager | null>(null);
  #rasterLayer: TslRasterLayer | null = null;
  #pixelPickKey: EventsKey | null = null;
  #rotationKey: EventsKey | null = null;
  #altGrDown = false;
  #altGrKeyDown: ((e: KeyboardEvent) => void) | null = null;
  #altGrKeyUp: ((e: KeyboardEvent) => void) | null = null;
  #altGrBlur: (() => void) | null = null;
  #rotation = $state(0);
  #isSar = $state(false);
  #azimuthAngle = $state<number | null>(null);
  #equipmentLayer: WebGLVectorLayer | null = null;
  #ghostLayer: WebGLVectorLayer | null = null;
  #activityLayer: VectorLayer | null = null;
  #personnelLayer: WebGLVectorLayer | null = null;
  #labelLayers: Record<AnnotateForm | "ghost" | "area", VectorLayer | null> = {
    equipment: null,
    personnel: null,
    activity: null,
    ghost: null,
    area: null,
  };
  #measurementLayer: VectorLayer | null = null;
  #interactions: Record<InteractionSet, ViewerInteractions | null> = {
    annotation: null,
    ghost: null,
    measurement: null,
  };
  #annotationSources: Record<AnnotateForm | "ghost", VectorSource> = {
    activity: new VectorSource(),
    equipment: new VectorSource(),
    ghost: new VectorSource(),
    personnel: new VectorSource(),
  };
  #areaSource = new VectorSource();
  #areaLayer: WebGLVectorLayer | null = null;
  #measurementSource = new VectorSource();
  #searchMarkerSource = new VectorSource();
  #searchMarkerLayer: VectorLayer | null = null;

  #equipmentFeatures = $state<Feature[]>([]);
  #selectedAnnotations = $state<Record<AnnotateForm, Feature[]>>({
    equipment: [],
    personnel: [],
    activity: [],
  });
  #hasSelectedAnnotations = $derived(
    Object.values(this.#selectedAnnotations).some((a) => a.length > 0),
  );
  enhancement = $state<Enhancement>({ ...defaultEnhancement });
  #contextMenu = $state<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);

  get projection() {
    return this.#map?.getView().getProjection() ?? null;
  }

  get selectedAnnotations() {
    return this.#selectedAnnotations;
  }

  get hasSelectedAnnotations(): boolean {
    return this.#hasSelectedAnnotations;
  }

  get equipmentFeatures() {
    return this.#equipmentFeatures;
  }

  get bandStretch() {
    return this.#bandStretch;
  }

  get coordMode(): CoordinateSpaceMode {
    return this.#coordMode;
  }

  get contextMenu() {
    return this.#contextMenu;
  }

  get rotation() {
    return this.#rotation;
  }

  get isSar() {
    return this.#isSar;
  }

  get azimuthAngle() {
    return this.#azimuthAngle;
  }

  #syncEquipmentFeatures = () => {
    this.#equipmentFeatures = this.#annotationSources.equipment
      .getFeatures()
      .slice();
  };

  constructor() {
    const source = this.#annotationSources.equipment;

    source.on("addfeature", this.#syncEquipmentFeatures);
    source.on("removefeature", this.#syncEquipmentFeatures);
  }

  #destroy() {
    if (this.#map === null) return;

    if (this.#pixelPickKey) {
      unByKey(this.#pixelPickKey);
      this.#pixelPickKey = null;
    }

    if (this.#rotationKey) {
      unByKey(this.#rotationKey);
      this.#rotationKey = null;
    }

    if (this.#altGrKeyDown) {
      window.removeEventListener("keydown", this.#altGrKeyDown);
      this.#altGrKeyDown = null;
    }
    if (this.#altGrKeyUp) {
      window.removeEventListener("keyup", this.#altGrKeyUp);
      this.#altGrKeyUp = null;
    }
    if (this.#altGrBlur) {
      window.removeEventListener("blur", this.#altGrBlur);
      this.#altGrBlur = null;
    }
    this.#altGrDown = false;

    this.#bandStretch?.stop();
    this.#bandStretch = null;

    const interactions = this.#map.getInteractions().getArray();
    interactions.forEach((i) => {
      this.#map!.removeInteraction(i);
    });

    const sources = [
      ...Object.values(this.#annotationSources),
      this.#areaSource,
      this.#measurementSource,
      this.#searchMarkerSource,
    ];

    for (const source of sources) source.clear(true);

    const layers = [
      this.#rasterLayer,
      this.#equipmentLayer,
      this.#ghostLayer,
      this.#activityLayer,
      this.#personnelLayer,
      this.#measurementLayer,
      this.#searchMarkerLayer,
      this.#areaLayer,
      ...Object.values(this.#labelLayers),
    ];

    layers.forEach((layer) => {
      if (layer) {
        layer.setSource(null);
        layer.dispose();
      }
    });

    this.#map.getLayers().clear();
    this.#map.setTarget(undefined);
    this.#map.dispose();

    this.#map = null;
    this.#rasterLayer = null;
    this.#equipmentLayer = null;
    this.#ghostLayer = null;
    this.#activityLayer = null;
    this.#personnelLayer = null;
    this.#measurementLayer = null;
    this.#searchMarkerLayer = null;

    (
      Object.keys(this.#labelLayers) as Array<AnnotateForm | "ghost" | "area">
    ).forEach((key) => {
      this.#labelLayers[key] = null;
    });

    this.#equipmentFeatures = [];
    this.#selectedAnnotations = {
      equipment: [],
      personnel: [],
      activity: [],
    };
    this.#contextMenu = null;
    this.#imageId = null;
    this.#imageExtent = null;
    this.#imageHeight = 0;
    this.#coordMode = "projected";
    this.#rotation = 0;
    this.#isSar = false;
    this.#azimuthAngle = null;
  }

  public async attach(
    target: HTMLElement,
    options: ImageViewerOptions,
    interactionSet: InteractionSet,
    interactionMode: InteractionMode,
  ) {
    this.#destroy();
    const lifecycle = ++this.#lifecycle;

    await this.#setupMap(
      target,
      options,
      interactionSet,
      interactionMode,
      lifecycle,
    );

    if (lifecycle !== this.#lifecycle || !this.#map) {
      return () => {};
    }

    return () => {
      if (lifecycle === this.#lifecycle) {
        this.#destroy();
      }
    };
  }

  public detach() {
    this.#lifecycle++;
    this.#destroy();
  }

  async #setupMap(
    target: HTMLElement,
    options: ImageViewerOptions,
    interactionSet: InteractionSet,
    interactionMode: InteractionMode,
    lifecycle: number,
  ) {
    this.#imageId = options.imageInfo.id;
    this.#isSar =
      options.imageInfo.sensor_type === "sar" ||
      options.imageInfo.image_type === "slc" ||
      options.imageInfo.image_type === "grd";
    this.#azimuthAngle =
      typeof options.imageInfo.azimuth_angle === "number" &&
      Number.isFinite(options.imageInfo.azimuth_angle)
        ? options.imageInfo.azimuth_angle
        : null;

    if (!this.#imageId) {
      throw new Error("Image ID is required");
    }

    const url = `/cog/${options.imageInfo.filename}.cog.tif`;

    let hasRpc = Boolean(options.imageInfo.has_rpc);
    let fullWidth = 2048;
    let fullHeight = 2048;
    let viewConfig: ConstructorParameters<typeof View>[0];
    let imageExtent: Extent;

    try {
      // Probe GeoTIFF header to determine RPC presence & native dimensions
      const tiff = await fromUrl(url, { allowFullFile: false });
      const baseImage = await tiff.getImage(0);
      fullWidth = baseImage.getWidth();
      fullHeight = baseImage.getHeight();
      const fd = baseImage.getFileDirectory() as unknown as
        Record<string, unknown> | undefined;
      hasRpc = detectHasRpc(options.imageInfo.has_rpc, fd);

      if (lifecycle !== this.#lifecycle) return;

      if (hasRpc) {
        this.#coordMode = "rpc_pixel";
        const bundle = createPixelProjection(fullWidth, fullHeight);
        imageExtent = bundle.extent;
        const maxLevels = Math.max(
          1,
          Math.ceil(Math.log2(Math.max(fullWidth, fullHeight) / 256)),
        );
        const pixelResolutions = Array.from({ length: maxLevels + 7 }, (_, i) =>
          Math.pow(2, maxLevels - i),
        );
        this.#maxZoomLevel = maxLevels;
        viewConfig = {
          projection: bundle.projection,
          extent: bundle.extent,
          center: [fullWidth / 2, fullHeight / 2],
          resolutions: pixelResolutions,
          zoom: 0,
          constrainResolution: false,
          constrainOnlyCenter: true,
          showFullExtent: true,
        };
      } else {
        this.#coordMode = "projected";
        const rasterSource = new GeoTIFF({
          sources: [{ url }],
          normalize: false,
        });
        const viewOptions = await rasterSource.getView();
        rasterSource.dispose();

        if (lifecycle !== this.#lifecycle) return;

        const nativeResolutions = viewOptions.resolutions;
        if (!nativeResolutions || !viewOptions.extent) {
          throw new Error("GeoTIFF missing projection extent or resolutions");
        }
        imageExtent = viewOptions.extent;
        this.#maxZoomLevel = nativeResolutions.length - 1;
        const lastRes = nativeResolutions[nativeResolutions.length - 1];
        const extendedResolutions = [...nativeResolutions];
        for (let i = 1; i <= 6; i++) {
          extendedResolutions.push(lastRes / Math.pow(2, i));
        }
        viewConfig = {
          ...viewOptions,
          resolutions: extendedResolutions,
          constrainResolution: false,
          constrainOnlyCenter: true,
          showFullExtent: true,
        };
      }
    } catch {
      // Fallback view when COG imagery is unavailable so overlays & controls remain usable
      if (lifecycle !== this.#lifecycle) return;
      this.#coordMode = hasRpc ? "rpc_pixel" : "projected";
      const bundle = createPixelProjection(fullWidth, fullHeight);
      imageExtent = bundle.extent;
      this.#maxZoomLevel = 4;
      viewConfig = {
        projection: bundle.projection,
        extent: bundle.extent,
        center: [fullWidth / 2, fullHeight / 2],
        zoom: 1,
        minZoom: 0,
        maxZoom: 10,
        constrainResolution: false,
        constrainOnlyCenter: true,
        showFullExtent: true,
      };
    }

    if (!target || this.#map) return;

    this.#imageExtent = imageExtent;
    this.#imageHeight = fullHeight;

    const pipeline = new TslPipeline({
      onDeviceLost: (backend, reason) => {
        void this.#bandStretch?.handleDeviceLost(backend, reason);
      },
    });

    this.#rasterLayer = new TslRasterLayer({
      pipeline,
      extent: imageExtent,
      coordMode: this.#coordMode,
      onCanvasReady: (canvas) => {
        this.#bandStretch?.attachCanvas(canvas);
      },
    });
    this.#equipmentLayer = new WebGLVectorLayer({
      source: this.#annotationSources.equipment,
      style: equipmentStyle,
      variables: {
        hoverId: "",
      },
    });
    this.#ghostLayer = new WebGLVectorLayer({
      source: this.#annotationSources.ghost,
      style: ghostStyle,
      variables: {
        hoverId: "",
      },
    });
    this.#personnelLayer = new WebGLVectorLayer({
      source: this.#annotationSources.personnel,
      style: equipmentStyle,
      variables: {
        hoverId: "",
      },
    });

    this.#activityLayer = new VectorLayer({
      source: this.#annotationSources.activity,
      style: activityStyle,
    });

    this.#areaLayer = new WebGLVectorLayer({
      source: this.#areaSource,
      style: areaStyle,
    });

    this.#labelLayers.equipment = new VectorLayer({
      source: this.#annotationSources.equipment,
      style: (feature) => styleAnnotationLabel(feature),
    });

    this.#labelLayers.ghost = new VectorLayer({
      source: this.#annotationSources.ghost,
      style: (feature) => styleAnnotationLabel(feature),
    });

    this.#labelLayers.personnel = new VectorLayer({
      source: this.#annotationSources.personnel,
      style: (feature) => styleAnnotationLabel(feature),
    });

    this.#labelLayers.area = new VectorLayer({
      source: this.#areaSource,
      style: (feature) => styleAreaLabel(feature),
    });

    this.#measurementLayer = new VectorLayer({
      source: this.#measurementSource,
      style: (feature) =>
        this.projection
          ? styleMeasurement(this.projection, feature, true)
          : undefined,
    });

    this.#searchMarkerLayer = new VectorLayer({
      source: this.#searchMarkerSource,
      style: styleSearchMarker,
    });

    this.#map = new Map({
      target: target,
      controls: [],
      layers: [
        this.#rasterLayer,
        this.#equipmentLayer,
        this.#ghostLayer,
        this.#activityLayer,
        this.#personnelLayer,
        this.#areaLayer,
        this.#measurementLayer,
        this.#searchMarkerLayer,
        ...Object.values(this.#labelLayers).filter(
          (l): l is VectorLayer => l !== null,
        ),
      ],
      view: new View(viewConfig),
    });

    this.#bandStretch = new BandStretchManager(
      pipeline,
      this.#rasterLayer,
      this.#map,
      url,
      {
        imageInfo: options.imageInfo,
        imageExtent,
        coordMode: this.#coordMode,
        hasRpc,
        radiometricParams: options.radiometricParams,
        rpcClient: this.#rpcClient,
        debounceMs: 350,
        lowPercentile: 2,
        highPercentile: 98,
        sampleSize: 256,
      },
    );
    this.#bandStretch.syncEnhancement(this.enhancement);
    this.#bandStretch.start();

    this.#pixelPickKey = this.#map.on("singleclick", (evt) => {
      if (this.#bandStretch && evt.coordinate) {
        void this.#bandStretch.pickPixelAtOlCoord([
          evt.coordinate[0],
          evt.coordinate[1],
        ]);
      }
    });

    const view = this.#map.getView();
    this.#rotation = view.getRotation() || 0;
    this.#rotationKey = view.on("change:rotation", () => {
      this.#rotation = view.getRotation() || 0;
    });

    this.#setupAnnotationInteractions();
    this.#setupMeasurementInteractions();
    this.#setupGhostInteractions();
    this.#setupRotateInteraction();

    this.updateInteraction(interactionSet, interactionMode);

    if (options.annotations.equipment?.length) {
      this.#loadAnnotations(options.annotations.equipment, "equipment");
    }

    if (options.annotations.personnel?.length) {
      this.#loadAnnotations(options.annotations.personnel, "personnel");
    }

    if (options.areas?.length) {
      this.#loadAreas(options.areas);
    }

    this.#setupContextMenu();
  }

  #setupRotateInteraction() {
    if (this.#map === null) return;

    const isAltGrKey = (e: KeyboardEvent) =>
      e.key === "AltGraph" ||
      e.code === "AltRight" ||
      (typeof e.getModifierState === "function" &&
        e.getModifierState("AltGraph"));

    this.#altGrKeyDown = (e: KeyboardEvent) => {
      if (isAltGrKey(e)) {
        this.#altGrDown = true;
      }
    };
    this.#altGrKeyUp = (e: KeyboardEvent) => {
      if (
        e.key === "AltGraph" ||
        e.code === "AltRight" ||
        (typeof e.getModifierState === "function" &&
          !e.getModifierState("AltGraph"))
      ) {
        this.#altGrDown = false;
      }
    };
    this.#altGrBlur = () => {
      this.#altGrDown = false;
    };

    window.addEventListener("keydown", this.#altGrKeyDown);
    window.addEventListener("keyup", this.#altGrKeyUp);
    window.addEventListener("blur", this.#altGrBlur);

    const rotateInteraction = new DragRotate({
      condition: (evt) => {
        if (this.#altGrDown) return true;
        const orig = evt.originalEvent as MouseEvent | PointerEvent | undefined;
        if (!orig) return false;
        if (
          typeof orig.getModifierState === "function" &&
          orig.getModifierState("AltGraph")
        ) {
          return true;
        }
        // Windows/Linux browsers synthesize Ctrl+Alt for AltGr
        return Boolean(
          orig.ctrlKey && orig.altKey && !orig.shiftKey && !orig.metaKey,
        );
      },
    });

    this.#map.addInteraction(rotateInteraction);
  }

  #setupAnnotationInteractions() {
    if (
      this.#map === null ||
      this.#equipmentLayer === null ||
      this.#personnelLayer === null
    )
      return;

    const layers = [this.#equipmentLayer, this.#personnelLayer];

    const handleFeatureEdit = async (features: Feature[]): Promise<void> => {
      const originalGeometries = features.map((feature) => ({
        feature,
        geometry: feature.getGeometry()?.clone(),
      }));

      try {
        await this.#persistFeatures(features, "edit");
      } catch (error) {
        originalGeometries.forEach(({ feature, geometry }) => {
          if (geometry) {
            feature.setGeometry(geometry);
          }
        });
        console.error("Failed to persist feature edits:", error);
      }
    };

    const handleHover = (features: Feature[]) => {
      const feature = features.length > 0 ? features[0] : null;
      const hoverId = feature ? feature.get("id") : "";

      this.#equipmentLayer?.updateStyleVariables({ hoverId });
      this.#personnelLayer?.updateStyleVariables({ hoverId });
    };

    const modifiable = new Collection<Feature>();

    const hover = new Select({
      condition: pointerMove,
      hitTolerance: 20,
      layers,
      filter: (feature) => !select.getFeatures().getArray().includes(feature),
      style: (feature) => styleAnnotationLabel(feature, true),
    });
    hover.on("select", (e) => {
      handleHover(e.selected);
    });

    const select: Select = new Select({
      addCondition: platformModifierKeyOnly,
      hitTolerance: 20,
      layers: layers,
      style: (feature) => {
        const features = select.getFeatures();
        const index = features.getArray().indexOf(feature as Feature);
        const baseLabel = styleAnnotationLabel(feature, true);

        return index >= 0 && baseLabel
          ? [
              baseLabel,
              new Style({
                text: styleText(`${index + 1}`, "bold 10px sans-serif", 3, -15),
              }),
              vertexStyle,
            ]
          : baseLabel;
      },
    });

    select.getFeatures().on("add", (e) => {
      e.element.set("selected", 1);

      const g = e.element.getGeometry();
      if (g instanceof Polygon || g instanceof MultiPolygon) {
        modifiable.push(e.element);
      }

      this.#syncSelectedAnnotations();
    });
    select.getFeatures().on("remove", (e) => {
      e.element.set("selected", 0);
      modifiable.remove(e.element);
      this.#syncSelectedAnnotations();
    });

    const dragBox = new DragBox({
      condition: shiftKeyOnly,
    });

    dragBox.on("boxend", () => {
      const extent = dragBox.getGeometry().getExtent();

      [
        this.#annotationSources.activity,
        this.#annotationSources.equipment,
        this.#annotationSources.personnel,
      ]
        .flatMap((source) => source.getFeaturesInExtent(extent))
        //.filter((f) => !select.getFeatures().getArray().includes(f));
        .forEach((f) => select.getFeatures().push(f));
    });

    dragBox.on("boxstart", () => {
      select.getFeatures().clear();
    });

    const modify = new Modify({ features: modifiable });
    modify.on("modifyend", (e) => {
      handleFeatureEdit(e.features.getArray());
    });

    const translate = new Translate({
      condition: platformModifierKeyOnly,
      features: select.getFeatures(),
    });
    translate.on("translateend", (e) => {
      handleFeatureEdit(e.features.getArray());
    });

    this.#interactions.annotation = {
      hover,
      select,
      modify,
      translate,
      draw: null,
      dragBox,
    };
  }

  #setupMeasurementInteractions() {
    if (this.#map === null || this.#measurementLayer === null) return;

    const modifiable = new Collection<Feature>();

    const hover = new Select({
      condition: pointerMove,
      hitTolerance: 5,
      layers: [this.#measurementLayer],
      filter: (feature) => !select.getFeatures().getArray().includes(feature),
      style: (feature) =>
        this.projection
          ? styleMeasurement(this.projection, feature, true, true)
          : undefined,
    });

    const select: Select = new Select({
      hitTolerance: 5,
      layers: [this.#measurementLayer],
      style: (feature) =>
        this.projection
          ? styleMeasurement(this.projection, feature, true, true, true)
          : undefined,
    });

    select.getFeatures().on("add", (e) => {
      const g = e.element.getGeometry();
      if (g instanceof LineString || g instanceof Polygon) {
        modifiable.push(e.element);
      }
    });
    select.getFeatures().on("remove", (e) => {
      modifiable.remove(e.element);
    });

    const modify = new Modify({
      features: modifiable,
      style: (feature) =>
        this.projection
          ? styleMeasurement(this.projection, feature, true)
          : undefined,
    });

    const translate = new Translate({
      condition: platformModifierKeyOnly,
      features: select.getFeatures(),
    });

    this.#interactions.measurement = {
      hover,
      select,
      modify,
      translate,
      draw: null,
      dragBox: null,
    };
  }

  #setupGhostInteractions() {
    if (this.#map === null || this.#ghostLayer === null) return;

    const modifiable = new Collection<Feature>();

    const handleHover = (features: Feature[]) => {
      const feature = features.length > 0 ? features[0] : null;
      const hoverId = feature ? feature.get("id") : "";

      this.#ghostLayer?.updateStyleVariables({ hoverId });
    };

    const hover = new Select({
      condition: pointerMove,
      hitTolerance: 20,
      layers: [this.#ghostLayer],
      filter: (feature) => !select.getFeatures().getArray().includes(feature),
      style: (feature) => styleAnnotationLabel(feature, true),
    });
    hover.on("select", (e) => {
      handleHover(e.selected);
    });

    const select: Select = new Select({
      addCondition: shiftKeyOnly,
      hitTolerance: 20,
      layers: [this.#ghostLayer],
      style: (feature) => {
        const baseLabel = styleAnnotationLabel(feature, true);
        return baseLabel ? [baseLabel, vertexStyle] : [vertexStyle];
      },
    });

    select.getFeatures().on("add", (e) => {
      const g = e.element.getGeometry();
      if (g instanceof LineString || g instanceof Polygon) {
        modifiable.push(e.element);
      }
    });
    select.getFeatures().on("remove", (e) => {
      modifiable.remove(e.element);
    });

    const dragBox = new DragBox({
      condition: shiftKeyOnly,
    });

    dragBox.on("boxend", () => {
      const extent = dragBox.getGeometry().getExtent();

      this.#annotationSources.ghost
        .getFeaturesInExtent(extent)
        .forEach((f) => select.getFeatures().push(f));
    });

    dragBox.on("boxstart", () => {
      select.getFeatures().clear();
    });

    const modify = new Modify({ features: modifiable });

    const translate = new Translate({
      condition: platformModifierKeyOnly,
      features: select.getFeatures(),
    });

    this.#interactions.ghost = {
      hover,
      select,
      modify,
      translate,
      draw: null,
      dragBox,
    };
  }

  #setupContextMenu() {
    if (this.#map === null) return;

    const getSelectedFeatures = (type: ContextMenuFeatureType): Feature[] => {
      switch (type) {
        case "equipment":
          return (
            this.#interactions.annotation?.select
              .getFeatures()
              .getArray()
              .filter((f) => f.get("type") === "equipment") ?? []
          );
        case "ghost":
          return (
            this.#interactions.ghost?.select.getFeatures().getArray() ?? []
          );
        case "measurement":
          return (
            this.#interactions.measurement?.select.getFeatures().getArray() ??
            []
          );
      }
    };

    const pluralLabel: Record<ContextMenuFeatureType, string> = {
      equipment: "equipment annotations",
      ghost: "ghosts",
      measurement: "measurements",
    };

    this.#map
      ?.getViewport()
      ?.addEventListener("contextmenu", (e: MouseEvent) => {
        e.preventDefault();

        const pixel = this.#map?.getEventPixel(e);
        if (!pixel) return;

        const layerChecks: Array<{
          layer: WebGLVectorLayer | VectorLayer | null;
          type: ContextMenuFeatureType;
          getLabel: (f: Feature) => string;
        }> = [
          {
            layer: this.#equipmentLayer,
            type: "equipment",
            getLabel: (f) => f.get("label"),
          },
          {
            layer: this.#ghostLayer,
            type: "ghost",
            getLabel: (f) => f.get("label"),
          },
          {
            layer: this.#measurementLayer,
            type: "measurement",
            getLabel: (f) => {
              const g = f.getGeometry();
              const projection = this.projection;
              if (!projection) return "";

              if (g instanceof Polygon)
                return `Area (${formatArea(g, projection)})`;
              if (g instanceof LineString)
                return `Length (${formatLength(g, projection)})`;
              return "";
            },
          },
        ];

        const items: ContextMenuItem[] = [];

        for (const { layer, type, getLabel } of layerChecks) {
          if (!layer) continue;
          const selected = getSelectedFeatures(type);
          let addedMultiForType = items.some(
            (i) => i.type == type && i.features.length > 1,
          );

          this.#map?.forEachFeatureAtPixel(
            pixel,
            (feature) => {
              const f = feature as Feature;
              if (selected.length > 1 && selected.includes(f)) {
                if (!addedMultiForType) {
                  items.push({
                    type,
                    features: selected,
                    label: `${selected.length} ${pluralLabel[type]}`,
                  });
                  addedMultiForType = true;
                }
                return;
              }
              items.push({
                type,
                features: [f],
                label: getLabel(f),
              });
            },
            { layerFilter: (l) => l === layer, hitTolerance: 10 },
          );
        }

        if (items.length === 0) {
          const coordinate = this.#map?.getCoordinateFromPixel(pixel);
          const projection = this.projection;
          if (!coordinate || !projection) {
            this.#contextMenu = null;
            return;
          }

          const lonlat = transform(coordinate, projection, "EPSG:4326");
          const [lon, lat] = lonlat;

          const point = new Point(lonlat);

          items.push({
            type: "coordinate",
            dms: toStringHDMS(lonlat),
            mgrs: MGRS.fromGeographic(lon, lat).toString(),
            wkt: new WKT().writeGeometry(point),
          });
        }

        this.#contextMenu = {
          x: e.clientX, //- rect.left,
          y: e.clientY, // - rect.top,
          items,
        };
      });

    this.#map.on("click", () => {
      this.#contextMenu = null;
    });
  }

  #createDrawAnnotationInteraction(annotateState: AnnotateState) {
    const draw = new Draw({
      source: this.#annotationSources[annotateState.layer],
      type: annotateState.geometry,
    });

    draw.on("drawend", async (e) => {
      const source = this.#annotationSources[annotateState.layer];

      e.feature.setProperties({
        id: crypto.randomUUID(),
        type: annotateState.layer,
        label: "Saving...",
        data: $state.snapshot(annotateState.data),
        metaData: {
          createdByUserId: "",
          modifiedByUserId: null,
          createdAtTimestamp: Date.now(),
          modifiedAtTimestamp: null,
        },
      });

      try {
        await this.#persistFeatures([e.feature], "draw");
        e.feature.set("label", annotateState.label);
      } catch (error) {
        source.removeFeature(e.feature);
        console.error("Failed to save annotation:", error);
      }
    });
    return draw;
  }

  #syncSelectedAnnotations() {
    if (!this.#interactions.annotation?.select) return;

    const selectedAnnotations: Record<AnnotateForm, Feature[]> = {
      activity: [],
      personnel: [],
      equipment: [],
    };

    for (const feature of this.#interactions.annotation.select
      .getFeatures()
      .getArray()) {
      const annotationType = feature.get("type") as AnnotateForm;

      if (!(annotationType in this.#selectedAnnotations)) continue;

      selectedAnnotations[annotationType].push(feature);
    }

    this.#selectedAnnotations = selectedAnnotations;
  }

  #loadAnnotations(records: AnnotationInfo[], type: AnnotateForm) {
    if (this.#map === null || this.projection === null) return;

    const format = new GeoJSON({
      dataProjection: "EPSG:4326",
      featureProjection: this.projection,
    });

    const features = records.map((record) => {
      const geometry = format.readGeometry(record.geometry) ?? undefined;
      const feature = new Feature({ geometry });

      feature.setProperties({
        id: record.id,
        type,
        label: record.label,
        data: record.data,
        metaData: record.metaData,
      });
      return feature;
    });
    this.#annotationSources[type].addFeatures(features);
  }

  #loadAreas(records: AreaInfo[]) {
    if (this.#map === null || this.projection === null) return;

    const format = new GeoJSON({
      dataProjection: "EPSG:4326",
      featureProjection: this.projection,
    });

    const features: Feature[] = [];
    for (const record of records) {
      const geometry = format.readGeometry(record.geometry) ?? undefined;
      const feature = new Feature({ geometry });

      feature.setProperties({
        name: record.name,
      });
      features.push(feature);
    }
    this.#areaSource.addFeatures(features);
  }

  async #persistFeatures(features: Feature[], mode: "draw" | "edit") {
    const format = new WKT();
    const mapProjection = this.projection;

    const payload = features
      .map((feature) => {
        const type = feature.get("type") as AnnotateForm;
        const serialize = serializers[type as keyof typeof serializers];
        const geometry = feature.getGeometry();
        if (geometry === undefined) return null;

        const data = feature.get("data") as ValidEquipmentData;
        const metaData = feature.get("metaData");
        const geometry4326 = mapProjection
          ? geometry.clone().transform(mapProjection, "EPSG:4326")
          : geometry;

        return {
          type: feature.get("type"),
          data: {
            id: feature.get("id"),
            image: this.#imageId,
            geometry: format.writeGeometry(geometry4326),
            ...serialize(data),
            createdByUserId: metaData.createdByUserId,
            modifiedByUserId: mode === "edit" ? "" : metaData.modifiedByUserId,
            createdAtTimestamp: metaData.createdAtTimestamp,
            modifiedAtTimestamp:
              mode === "edit" ? Date.now() : metaData.modifiedAtTimestamp,
          },
        };
      })
      .filter(Boolean);

    if (!payload.length) return;

    const response = await fetch("/api/update-annotations", {
      method: "POST",
      headers: { "Content-Type": "application/msgpack" },
      body: encode(payload),
    });

    if (!response.ok) {
      throw new Error(`Failed to persist features: ${response.statusText}`);
    }
  }

  public updateInteraction(set: InteractionSet, mode: InteractionMode) {
    if (this.#map === null || this.#interactions === null) return;

    for (const key of Object.keys(this.#interactions) as InteractionSet[]) {
      if (key === set) continue;
      const other = this.#interactions[key];
      if (!other) continue;
      Object.values(other).forEach((i) => {
        if (i) this.#map?.removeInteraction(i);
      });
    }

    const interactions = this.#interactions[set];
    if (!interactions) return;

    const { draw, ...editInteractions } = interactions;

    if (mode === "draw") {
      Object.values(editInteractions).forEach((i) => {
        if (i) this.#map?.removeInteraction(i);
      });
      if (draw) this.#map.addInteraction(draw);
    } else {
      if (draw) this.#map.removeInteraction(draw);
      Object.values(editInteractions).forEach((i) => {
        if (i) this.#map?.addInteraction(i);
      });
    }
  }

  public updateDrawAnnotationInteraction(
    annotateState: AnnotateState,
    isActive: boolean,
  ) {
    if (this.#map === null || this.#interactions.annotation === null) return;

    if (this.#interactions.annotation.draw) {
      this.#map.removeInteraction(this.#interactions.annotation.draw);
    }

    const draw = this.#createDrawAnnotationInteraction(annotateState);

    this.#interactions.annotation.draw = draw;
    this.#map.addInteraction(draw);
    draw.setActive(isActive);
  }

  public updateDrawMeasurementInteraction(
    type: MeasurementType,
    isActive: boolean,
  ) {
    if (
      this.#map === null ||
      this.projection === null ||
      this.#interactions.measurement === null
    )
      return;

    if (this.#interactions.measurement.draw) {
      this.#map.removeInteraction(this.#interactions.measurement.draw);
    }

    const drawType = type === "length" ? "LineString" : "Polygon";
    const draw = new Draw({
      source: this.#measurementSource,
      type: drawType,
      condition: (e) => primaryAction(e) && mouseOnly(e),
      style: (feature) => styleMeasurement(this.projection!, feature, true),
    });

    this.#interactions.measurement.draw = draw;
    this.#map.addInteraction(draw);
    draw.setActive(isActive);
  }

  public removeMeasurements(features: Feature[]) {
    this.#measurementSource.removeFeatures(features);
  }

  public clearMeasurements() {
    this.#measurementSource.clear();
  }

  public addGhosts(records: AnnotationBaseInfo[]) {
    if (this.#map === null || this.projection === null) return;

    this.clearGhosts();

    const format = new GeoJSON({
      featureProjection: this.projection,
      dataProjection: this.projection,
    });

    const features: Feature[] = [];
    for (const record of records) {
      const geometry = format.readGeometry(record.geometry) ?? undefined;
      const feature = new Feature({ geometry });

      feature.setProperties({
        id: record.id,
        type: "equipment",
        label: record.label,
        data: record.data,
      });
      features.push(feature);
    }
    this.#annotationSources.ghost.addFeatures(features);
  }

  public async acceptGhosts(features: Feature[]) {
    for (const feature of features) {
      feature.setProperties({
        id: crypto.randomUUID(),
        metaData: {
          createdByUserId: "",
          modifiedByUserId: null,
          createdAtTimestamp: Date.now(),
          modifiedAtTimestamp: null,
        },
      });
    }

    this.#annotationSources.ghost.removeFeatures(features);
    this.#annotationSources.equipment.addFeatures(features);
    await this.#persistFeatures(features, "draw");
  }

  public removeGhosts(features: Feature[]) {
    this.#annotationSources.ghost.removeFeatures(features);
  }

  public clearGhosts() {
    this.#annotationSources.ghost.clear();
  }

  public applyEnhancement() {
    this.#bandStretch?.syncEnhancement(this.enhancement);
  }

  public resetEnhancement() {
    this.enhancement = { ...defaultEnhancement };
    this.#bandStretch?.syncEnhancement(this.enhancement);
    this.#bandStretch?.reset();
  }

  public async pickPixelAtCoordinate(coord: Coordinate) {
    if (!this.#bandStretch) return null;
    return this.#bandStretch.pickPixelAtOlCoord([coord[0], coord[1]]);
  }

  public updateFeatureData(
    feature: Feature,
    data: ActivityData | EquipmentData | PersonnelData,
  ) {
    const type = feature.get("type") as AnnotateForm | null;
    if (!type) return;

    const geometry = feature.getGeometry()?.getType() ?? "";
    const label = formatAnnotationLabel(type, geometry, data);

    feature.setProperties({
      data,
      label,
    });
    feature.changed();

    this.#syncSelectedAnnotations();
    this.#persistFeatures([feature], "edit");
  }

  public async convertPointFeaturesToPolygons(
    features: Feature[],
    sizeMeters: number = 3,
  ) {
    const mapProjection = this.projection;
    if (!mapProjection) return;

    const pointFeatures = features.filter(
      (f) => f.getGeometry() instanceof Point,
    );

    if (!pointFeatures.length) return;

    const conversions = pointFeatures.map((feature) => {
      const point = feature.getGeometry() as Point;
      const coords = point.getCoordinates();

      const [mx, my] = transform(coords, mapProjection, "EPSG:3857");
      const half = sizeMeters / 2;
      const squareCoordsMeters = [
        [
          [mx - half, my - half],
          [mx + half, my - half],
          [mx + half, my + half],
          [mx - half, my + half],
          [mx - half, my - half],
        ],
      ];

      const squareCoords = [
        squareCoordsMeters[0].map((c) =>
          transform(c, "EPSG:3857", mapProjection),
        ),
      ];
      const polygon = new Polygon(squareCoords);

      const metaData = $state.snapshot(feature.get("metaData"));
      const oldMetaData = structuredClone(metaData);
      const modifiedAtTimestamp = Date.now();

      return {
        feature,
        point,
        polygon,
        oldMetaData,
        modifiedAtTimestamp,
      };
    });

    for (const { feature, polygon, modifiedAtTimestamp } of conversions) {
      feature.setGeometry(polygon);
      const metaData = feature.get("metaData");
      metaData.modifiedByUserId = "";
      metaData.modifiedAtTimestamp = modifiedAtTimestamp;
      feature.setProperties({ metaData });
      feature.changed();
    }
    this.#syncSelectedAnnotations();

    const format = new WKT();
    const payload = conversions.map(
      ({ feature, polygon, modifiedAtTimestamp }) => ({
        id: feature.get("id"),
        geometry: format.writeGeometry(polygon),
        modifiedByUserId: "",
        modifiedAtTimestamp: modifiedAtTimestamp,
      }),
    );

    try {
      const response = await fetch("/api/convert-annotation", {
        method: "POST",
        headers: { "Content-Type": "application/msgpack" },
        body: encode({ conversions: payload }),
      });

      if (!response.ok) {
        throw new Error(`Failed to persist features: ${response.statusText}`);
      }
    } catch (error) {
      for (const { feature, point, oldMetaData } of conversions) {
        feature.setGeometry(point);
        feature.setProperties(oldMetaData);
        feature.changed();
      }
      this.#syncSelectedAnnotations();
      console.error("Failed to convert features to polygons:", error);
    }
  }

  public removeAnnotations(features: Feature[]) {
    if (this.#interactions.annotation === null) return;

    const selected = this.#interactions.annotation.select.getFeatures();
    const payload: Record<string, string[]> = {};

    for (const feature of features) {
      const annotationType = feature.get("type") as AnnotateForm | null;
      if (!annotationType) continue;

      const source = this.#annotationSources[annotationType];
      if (!source) continue;

      selected.remove(feature);
      source.removeFeature(feature);

      const geometryType = feature.getGeometry()?.getType();
      if (!geometryType) continue;

      const id = feature.get("id");

      const key = `${annotationType}_${geometryType.toLowerCase()}`;
      (payload[key] ??= []).push(id);
    }

    this.#syncSelectedAnnotations();

    if (Object.keys(payload).length === 0) return;

    fetch("/api/delete-annotations", {
      method: "POST",
      headers: { "Content-Type": "application/msgpack" },
      body: encode(payload),
    });
  }

  public selectAllAnnotations(annotationType: AnnotateForm) {
    if (this.#interactions.annotation === null) return;

    const select = this.#interactions.annotation.select;
    const source = this.#annotationSources[annotationType];

    select.getFeatures().clear();
    source.getFeatures().forEach((f) => select.getFeatures().push(f));
  }

  public getViewExtentWkt(): string | null {
    if (this.#map === null) return null;

    const view = this.#map.getView();
    const extent = view.calculateExtent(this.#map.getSize());
    const extent4326 = transformExtent(
      extent,
      view.getProjection(),
      "EPSG:4326",
    );
    const polygon = fromExtent(extent4326);

    return new WKT().writeGeometry(polygon);
  }

  public zoomToGeometry(geometry: SimpleGeometry, options: ZoomOptions = {}) {
    if (this.#map === null || this.projection === null) return;

    const target =
      options.sourceProjection &&
      options.sourceProjection !== this.projection.getCode()
        ? geometry.clone().transform(options.sourceProjection, this.projection)
        : geometry;

    const extent = target.getExtent();
    if (!extent) return;

    this.#map.getView().fit(extent, {
      padding: options.padding ?? [50, 50, 50, 50],
      maxZoom: options.maxZoom,
      duration: options.duration ?? 100,
    });
  }

  public zoomToFeatures(features: Feature[], options: ZoomOptions = {}) {
    if (!features.length) return;

    const geometries = features
      .map((f) => f.getGeometry())
      .filter((g): g is Geometry => g !== undefined);

    if (!geometries.length) return;

    const extent = geometries.reduce(
      (acc, g) => extend(acc, g.getExtent()),
      createEmpty(),
    );

    this.zoomToGeometry(fromExtent(extent), options);
  }

  public toggleLayerVisibility(
    layer:
      | "equipment"
      | "personnel"
      | "activity"
      | "area"
      | "measurement"
      | "labels",
    visible?: boolean,
  ) {
    if (this.#map === null) return;

    const apply = (
      l: TslRasterLayer | WebGLVectorLayer | VectorLayer | null,
    ) => {
      if (!l) return;
      l.setVisible(visible ?? !l.getVisible());
    };

    switch (layer) {
      case "activity":
        apply(this.#activityLayer);
        break;
      case "area":
        apply(this.#areaLayer);
        break;
      case "equipment":
        apply(this.#equipmentLayer);
        break;
      case "personnel":
        apply(this.#personnelLayer);
        break;
      case "measurement":
        apply(this.#measurementLayer);
        break;
      case "labels":
        const layers = Object.values(this.#labelLayers).filter(
          (l): l is VectorLayer => l !== null,
        );
        if (!layers.length) return;
        const next = visible ?? !layers[0].getVisible();
        layers.forEach((l) => l.setVisible(next));
        break;
    }
  }

  public goToCoordinate(coordinate: Coordinate): boolean {
    if (this.#map === null || this.projection === null) return false;

    if (this.#coordMode === "rpc_pixel" && this.#imageId) {
      // Planned backend RPC endpoint resolves lon/lat → image pixel coordinates
      void this.#rpcClient
        .projectedToPixel(this.#imageId, {
          lon: coordinate[0],
          lat: coordinate[1],
        })
        .then((px) => {
          if (!px || !this.#map) return;
          const olCoord = imagePixelToOlCoord(px, this.#imageHeight);
          this.#searchMarkerSource.clear();
          const feature = new Feature({ geometry: new Point(olCoord) });
          feature.set("label", toStringHDMS(coordinate));
          this.#searchMarkerSource.addFeature(feature);
          this.#map.getView().animate({
            center: olCoord,
            zoom: this.#maxZoomLevel,
            duration: 300,
          });
        });
      return true;
    }

    const mapCoordinate = transform(coordinate, "EPSG:4326", this.projection);

    if (
      this.#imageExtent &&
      !containsCoordinate(this.#imageExtent, mapCoordinate)
    ) {
      return false;
    }

    this.#searchMarkerSource.clear();
    const feature = new Feature({ geometry: new Point(mapCoordinate) });
    feature.set("label", toStringHDMS(coordinate));
    this.#searchMarkerSource.addFeature(feature);

    this.#map.getView().animate({
      center: mapCoordinate,
      zoom: this.#maxZoomLevel,
      duration: 300,
    });

    return true;
  }

  #normalizeRotation(rad: number): number {
    let r = rad % (Math.PI * 2);
    if (r > Math.PI) r -= Math.PI * 2;
    if (r < -Math.PI) r += Math.PI * 2;
    return r;
  }

  public setRotation(rotationRad: number, animate = false) {
    const view = this.#map?.getView();
    if (!view) return;
    if (animate) {
      const current = view.getRotation() || 0;
      const delta = this.#normalizeRotation(rotationRad - current);
      view.animate({ rotation: current + delta, duration: 280 });
    } else {
      view.setRotation(rotationRad);
    }
  }

  public resetRotation() {
    this.setRotation(0, true);
  }

  public rotateNorth() {
    this.setRotation(0, true);
  }

  /** Rotate so the image look azimuth points straight up on screen (EO imagery). */
  public rotateLookAzimuthUp() {
    if (this.#azimuthAngle === null) return;
    const rad = -(this.#azimuthAngle * Math.PI) / 180;
    this.setRotation(rad, true);
  }

  /** Rotate SAR imagery so radar shadows point straight down on screen. */
  public rotateShadowsDown() {
    if (this.#azimuthAngle === null) return;
    const rad = Math.PI - (this.#azimuthAngle * Math.PI) / 180;
    this.setRotation(rad, true);
  }

  public clearSearchMarker() {
    this.#searchMarkerSource.clear();
  }

  public closeContextMenu() {
    this.#contextMenu = null;
  }
}

const VIEWER_CONTROLLER_KEY = Symbol("VIEWER_CONTROLLER");

export function setImageViewerController() {
  const state = new ImageViewerController();
  return setContext(VIEWER_CONTROLLER_KEY, state);
}

export function getImageViewerController() {
  const context = getContext<ReturnType<typeof setImageViewerController>>(
    VIEWER_CONTROLLER_KEY,
  );
  if (!context) {
    throw new Error("getImageViewerController must be used within a provider");
  }
  return context;
}
