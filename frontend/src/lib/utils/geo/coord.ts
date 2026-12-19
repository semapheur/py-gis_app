import { UTM } from "#lib/utils/geo/utm.js";
import { MGRS } from "#lib/utils/geo/mgrs.js";
import { LatLon } from "#lib/utils/geo/latlon.js";

export type CoordinateType = LatLon | UTM | MGRS;

function parseLatLon(latlonText: string): LatLon {
  return LatLon.parse(latlonText);
}

export function parseUtm(utmText: string) {
  return UTM.parse(utmText);
}

export function parseMgrs(mgrsText: string) {
  return MGRS.parse(mgrsText);
}

function tryParsers<T>(value: string, parsers: Array<(v: string) => T>): T {
  for (const parse of parsers) {
    try {
      return parse(value);
    } catch {}
  }
  throw new Error(`No parser could handle: ${value}`);
}

export function parseCoordinates(coordinateText: string) {
  return tryParsers<CoordinateType>(coordinateText, [
    parseLatLon,
    parseUtm,
    parseMgrs,
  ]);
}

export function toLatLon(coordinate: CoordinateType): LatLon {
  return coordinate instanceof LatLon ? coordinate : coordinate.toLatLon();
}
