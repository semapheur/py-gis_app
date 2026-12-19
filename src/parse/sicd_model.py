from typing import Literal, TypedDict


class RadarModeObject(TypedDict):
  ModeType: Literal["SPOTLIGHT", "STRIPMAP", "DYNAMIC STRIPMAP"]
  ModeID: str | None


class CollectionInfoObject(TypedDict):
  CollectorName: str
  CoreName: str
  CollectType: Literal["MONOSTATIC", "BISTATIC"]
  RadarMode: RadarModeObject
  Classification: str
  CountryCode: str | None
  Parameter: dict[str, str] | None


class XYZ(TypedDict):
  X: float
  Y: float
  Z: float


class LatLon(TypedDict):
  Lat: float
  Lon: float


class LatLonHeight(LatLon):
  HAE: float


class LatLonHeightIndex(LatLonHeight):
  index: int


class SceneCenterPointObject(TypedDict):
  ECF: XYZ
  LLH: LatLonHeight


class ImageCorner(LatLon):
  index: Literal["1:FRFC", "2:FRLC", "3:LRLC", "4:LRFC"]


class GeoDataObject(TypedDict):
  EarthModel: str
  SCP: SceneCenterPointObject
  ImageCorners: list[ImageCorner]


class Polynomial(TypedDict):
  Coefs: list[list[float]]


class WeightType(TypedDict):
  WindowName: str
  Parameter: dict[str, str] | None


class GridAxis(TypedDict):
  UVectECF: XYZ
  SS: float
  ImpRespWid: float
  Sgn: Literal[-1, 1]
  ImpRespBW: float
  KCtr: float
  DeltaK1: float
  DeltaK2: float
  DeltaKCOAPoly: Polynomial | None
  WgtType: WeightType | None
  WgtFunct: list[float] | None


class GridObject(TypedDict):
  ImagePlane: Literal["GROUND", "SLANT", "OTHER"]
  Type: Literal["RGAZIM", "RGZERO", "XRGYCR", "XCTYAT", "PLANE"]
  TimeCOAPoly: Polynomial
  Row: GridAxis
  Col: GridAxis


class InterPulsePeriod(TypedDict):
  TStart: float
  TEnd: float
  IPPStart: float
  IPPEnd: float
  IPPPoly: Polynomial
  index: int


class TimelineObject(TypedDict):
  CollectStart: str
  CollectDuration: float
  IPP: list[InterPulsePeriod]


class SceneCenterPointCenterOfAperture(TypedDict):
  SCPTime: float
  ARPPos: XYZ
  ARPVel: XYZ
  ARPAcc: XYZ
  SideOfTrack: Literal["L", "R"]
  SlantRange: float
  GroundRange: float
  DopplerConeAng: float
  GrazeAng: float
  IncidenceAng: float
  TwistAng: float
  SlopeAng: float
  AzimAng: float
  LayoverAng: float


class MinMax(TypedDict):
  Min: float
  Max: float


class TxStep(TypedDict):
  WFIndex: int | None
  TxPolarization: Literal["V", "H", "RHC", "LHC", "OTHER"] | None


class ChanParameters(TypedDict):
  TxRcvPolarization: Literal[
    "V:V",
    "H:H",
    "H:V",
    "RHC:RHC",
    "RHC:LHC",
    "LHC:RHC",
    "LHC:LHC",
    "RHC:V",
    "RHC:H",
    "LHC:V",
    "LHC:H",
    "V:RHC",
    "V:LHC",
    "H:RHC",
    "H:LHC",
    "OTHER",
    "UNKNOWN",
  ]
  RcvAPCIndex: int | None


class WFParameters(TypedDict):
  TxPulseLength: float | None
  TxRFBandwidth: float | None
  TxFreqStart: float | None
  TxFMRate: float | None
  RcvDemodType: Literal["STRETCH", "CHIRP"] | None
  RcvWindowLength: float | None
  ADCSampleRate: float | None
  RcvIFBandwith: float | None
  RcvFreqStart: float | None
  RcvFMRate: float | None


class ReferencePoint(TypedDict):
  ECF: XYZ
  Line: float
  Sample: float


class XDirection(TypedDict):
  UVectECF: XYZ
  LineSpacing: float
  NumLines: int
  FirstLine: int


class YDirection(TypedDict):
  UVectECF: XYZ
  SampleSpacing: float
  NumSamples: int
  FirstSample: int


class Segment(TypedDict):
  StartLine: int
  StartSample: int
  EndLine: int
  EndSample: int
  Identifier: str


class PlaneObject(TypedDict):
  RefPt: ReferencePoint
  XDir: XDirection
  YDir: YDirection
  SegmentList: list[Segment] | None
  Orientation: Literal["UP", "DOWN", "LEFT", "RIGHT", "ARBITRARY"] | None


class AreaObject(TypedDict):
  Corner: list[LatLonHeightIndex]
  Plane: PlaneObject | None
  Parameter: dict[str, str] | None


class RadarCollectionObject(TypedDict):
  TxFrequency: MinMax
  RefFreqIndex: int | None
  Waveform: list[WFParameters] | None
  TxPolarization: Literal["V", "H", "RHC", "LHC", "OTHER", "UNKNOWN", "SEQUENCE"]
  TxSequence: list[TxStep] | None
  RcvChannels: list[ChanParameters]
  Area: AreaObject | None


class NoiseLevelObject(TypedDict):
  NoiseLevelType: Literal["ABSOLUTE", "RELATIVE"]
  NoisePoly: Polynomial


class RadiometricObject(TypedDict):
  NoiseLevel: NoiseLevelObject | None
  RCSSFPoly: Polynomial | None
  SigmaZeroSFPoly: Polynomial | None
  BetaZeroSFPoly: Polynomial | None
  GammaZeroSFPoly: Polynomial | None


class Sicd(TypedDict):
  CollectionInfo: CollectionInfoObject
  ImageCreation: dict
  ImageData: dict
  GeoData: GeoDataObject
  Grid: GridObject
  Timeline: TimelineObject
  Position: dict
  RadarCollection: RadarCollectionObject
  SCPCOA: SceneCenterPointCenterOfAperture
  Radiometric: RadiometricObject | None
  Antenna: dict | None
  ErrorStatistics: dict | None
  PFA: dict


class SicdObject(TypedDict):
  version: str
  metadata: Sicd
