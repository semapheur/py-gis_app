import proj4 from "proj4";
import { UTM } from "#lib/utils/geo/utm.js";
import { type LatLon } from "#lib/utils/geo/latlon.js";
import { polygonToWkt } from "./wkt";

const BAND_LETTERS = "CDEFGHJKLMNPQRSTUVWX";

function bandLatitudeRange(band: string): [number, number] {
  const upper = band.toUpperCase();
  MGRS.validateBand(upper);

  const index = BAND_LETTERS.indexOf(upper);
  const min = -80 + index * 8;
  const max = upper === "X" ? 84 : min + 8;

  return [min, max];
}

function getBandLetter(lat: number): string {
  if (lat < -80 || lat > 84) {
    throw new Error(`Latitude out MGRS range (-80 to 84): ${lat}`);
  }

  if (lat > 72) return "X";
  const index = Math.floor((lat + 80) / 8);
  return BAND_LETTERS.charAt(index);
}

export class MGRS {
  static readonly #columnLetters = ["ABCDEFGH", "JKLMNPQR", "STUVWXYZ"];

  static readonly #rowLetters = [
    "ABCDEFGHJKLMNPQRSTUV",
    "FGHJKLMNPQRSTUVABCDE",
  ];

  static readonly #mgrsPattern =
    /^(\d{1,2})([C-HJ-NP-X])(?:([A-HJ-NP-Z][A-HJ-NP-V])((\d{2}){0,5}))?$/i;
  static readonly #mgrsInvalidPattern = /^3[246]X.*$/;

  readonly #zone: number;
  readonly #band: string;
  readonly #column: string;
  readonly #row: string;
  readonly #easting: number;
  readonly #northing: number;
  readonly #precision: number;

  constructor(
    zone: number,
    band: string,
    easting: number,
    northing: number,
    precision: number,
    column?: string,
    row?: string,
  ) {
    UTM.validateZone(zone);
    MGRS.validateBand(band);

    this.#zone = zone;
    this.#band = band;
    this.#column = column ?? MGRS.getColumnLetter(zone, easting);
    this.#row = row ?? MGRS.getRowLetter(zone, northing);
    this.#easting = easting;
    this.#northing = northing;
    this.#precision = precision;
  }

  public static parse(mgrs: string): MGRS {
    const mgrsNormalized = mgrs.replaceAll(/\s/g, "");

    const matches = mgrsNormalized.match(MGRS.#mgrsPattern);
    if (!matches) {
      throw new Error(`Invalid MGRS: ${mgrs}`);
    }

    const zone = Number.parseInt(matches[1]);
    const band = matches[2].toUpperCase().charAt(0);

    let squareLetters = matches[3];
    if (!squareLetters) {
      throw new Error(`Parsing for passed format not implemented: ${mgrs}`);
    }

    squareLetters = squareLetters.toUpperCase();

    const column = squareLetters.charAt(0);
    const row = squareLetters.charAt(1);

    const location = matches[4] || "";
    if (location.length === 0) {
      throw new Error(`Parsing for passed format not implemented: ${mgrs}`);
    }

    const precision = location.length / 2;
    const multiplier = Math.pow(10.0, 5 - precision);
    const easting = Number(location.substring(0, precision)) * multiplier;
    const northing = Number(+location.substring(precision)) * multiplier;

    return new MGRS(zone, band, easting, northing, precision, column, row);
  }

  public toUTM() {
    const easting = this.getUTMEasting();
    const northing = this.getUTMNorthing();
    const hemisphere = UTM.getHemisphere(this.#band);

    return new UTM(this.#zone, hemisphere, easting, northing);
  }

  public getUTMEasting(): number {
    const columnLetters = MGRS.getColumnLetters(this.#zone);
    const columnIndex = columnLetters.indexOf(this.#column);
    if (columnIndex === -1) {
      throw new Error(
        `Invalid MGRS column letter '${this.#column}' for zone ${this.#zone}`,
      );
    }
    const e100kNum = (columnIndex + 1) * 100000.0;

    return e100kNum + this.#easting;
  }

  public getUTMNorthing(): number {
    const rowLetters = MGRS.getRowLetters(this.#zone);
    const rowIndex = rowLetters.indexOf(this.#row);
    if (rowIndex === -1) {
      throw new Error(
        `Invalid MGRS row letter '${this.#row}' for zone ${this.#zone}`,
      );
    }
    const n100kNum = rowIndex * 100000.0;

    const [minLat, maxLat] = bandLatitudeRange(this.#band);
    const centralMeridian = (this.#zone - 1) * 6 - 180 + 3;
    const hemisphere = UTM.getHemisphere(this.#band);
    const utmProjection = `+proj=utm +zone=${this.#zone} +${hemisphere} +datum=WGS84 +units=m +no_defs`;

    const minNorthing = proj4("EPSG:4326", utmProjection, [
      centralMeridian,
      minLat,
    ])[1];
    const maxNorthing = proj4("EPSG:4326", utmProjection, [
      centralMeridian,
      maxLat,
    ])[1];
    const midNorthing = (minNorthing + maxNorthing) / 2;

    const mod2M = n100kNum + this.#northing;
    const n2M = Math.round((midNorthing - mod2M) / 2_000_000) * 2_000_000;

    return n2M + mod2M;
  }

  public toLatLon(): LatLon {
    return this.toUTM().toLatLon();
  }

  public static fromGeographic(
    lon: number,
    lat: number,
    precision: number = 5,
  ): MGRS {
    const utm = UTM.fromGeographic(lon, lat);
    const band = getBandLetter(lat);

    const column = MGRS.getColumnLetter(utm.zone, utm.easting);
    const row = MGRS.getRowLetter(utm.zone, utm.northing);

    const easting100k = Math.floor(utm.easting) % 100_000;
    const northing100k = Math.floor(utm.northing) % 100_000;

    return new MGRS(
      utm.zone,
      band,
      easting100k,
      northing100k,
      precision,
      column,
      row,
    );
  }

  public toString(): string {
    const divisor = Math.pow(10, 5 - this.#precision);
    const easting = Math.floor(this.#easting / divisor)
      .toString()
      .padStart(this.#precision, "0");

    const northing = Math.floor(this.#northing / divisor)
      .toString()
      .padStart(this.#precision, "0");

    return `${this.#zone}${this.#band}${this.#column}${this.#row}${easting}${northing}`;
  }

  public getGridPolygon(): GeoJSON.Polygon {
    const resolution = Math.pow(10, 5 - this.#precision);

    const utmSw = this.toUTM();
    const { zone, hemisphere, easting, northing } = utmSw;

    const utmSe = new UTM(zone, hemisphere, easting + resolution, northing); // southeast
    const utmNe = new UTM(
      zone,
      hemisphere,
      easting + resolution,
      northing + resolution,
    );
    const utmNw = new UTM(zone, hemisphere, easting, northing + resolution);

    const corners = [utmSw, utmSe, utmNe, utmNw];

    const coords = corners.map((c) => {
      const latlon = c.toLatLon();
      return [latlon.longitude, latlon.latitude];
    });

    coords.push(coords[0]);

    return {
      type: "Polygon",
      coordinates: [coords],
    };
  }

  public gridToWkt() {
    const grid = this.getGridPolygon();
    return polygonToWkt(grid);
  }

  public static validateBand(letter: string) {
    const letterCode = letter.charCodeAt(0);
    const omittedLetters = "IO";
    if (
      letterCode < "C".charCodeAt(0) ||
      letterCode > "X".charCodeAt(0) ||
      omittedLetters.includes(letter)
    ) {
      throw new Error(`Invalid band letter (CDEFGHJKLMNPQRSTUVWX): ${letter}`);
    }
  }

  public static getColumnLetter(zone: number, easting: number) {
    const column = Math.floor(easting / 100000);
    const columnLetters = MGRS.getColumnLetters(zone);
    return columnLetters.charAt(column - 1);
  }

  public static getRowLetter(zone: number, northing: number): string {
    const row = Math.floor(northing / 100000) % 20;
    const rowLetters = MGRS.getRowLetters(zone);
    return rowLetters.charAt(row);
  }

  private static getColumnLetters(zone: number): string {
    return MGRS.#columnLetters[(zone - 1) % 3];
  }

  private static getRowLetters(zone: number): string {
    return MGRS.#rowLetters[(zone - 1) % 2];
  }
}
