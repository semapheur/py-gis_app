type LatLonFormat = "dms" | "ddm" | "dd";

function formatFloat(float: number, decimals: number | null) {
  return decimals === null ? float.toString() : float.toFixed(decimals);
}

export class LatLon {
  readonly #latitude: number;
  readonly #longitude: number;

  constructor(longitude: number, latitude: number) {
    const { normalizedLatitude, flipLongitude } =
      LatLon.normalizeLatitude(latitude);

    let normalizedLongitude = LatLon.normalizeLongitude(longitude);
    if (flipLongitude) {
      normalizedLongitude *= -1;
    }

    this.#longitude = normalizedLongitude;
    this.#latitude = normalizedLatitude;
  }

  get latitude() {
    return this.#latitude;
  }

  get longitude() {
    return this.#longitude;
  }

  get lonlat() {
    return [this.#longitude, this.#latitude];
  }

  public toGeoJson(): GeoJSON.Point {
    return {
      type: "Point",
      coordinates: [this.#longitude, this.#latitude],
    };
  }

  public print(
    format: LatLonFormat,
    decimals: number | null = null,
    separator: string = " ",
  ) {
    const latHem = Math.sign(this.#latitude) >= 0 ? "N" : "S";
    const lonHem = Math.sign(this.#longitude) >= 0 ? "E" : "W";

    if (format === "dd") {
      const lat = Math.abs(this.#latitude);
      const lon = Math.abs(this.#longitude);

      return `${formatFloat(lat, decimals)}°${latHem}${separator}${formatFloat(lon, decimals)}°${lonHem}`;
    }

    if (format === "ddm") {
      const lat = LatLon.toDDM(this.#latitude);
      const lon = LatLon.toDDM(this.#longitude);

      const latText = `${lat.d}°${formatFloat(lat.m, decimals)}'${latHem}`;
      const lonText = `${lon.d}°${formatFloat(lon.m, decimals)}'${lonHem}`;
      return `${latText}${separator}${lonText}`;
    }

    if (format === "dms") {
      const lat = LatLon.toDMS(this.#latitude);
      const lon = LatLon.toDMS(this.#longitude);

      const latText = `${lat.d}°${lat.m}'${formatFloat(lat.s, decimals)}''${latHem}`;
      const lonText = `${lon.d}°${lon.m}'${formatFloat(lon.s, decimals)}''${lonHem}`;
      return `${latText}${separator}${lonText}`;
    }
  }

  public toWkt(decimals: number | null = null) {
    return `POINT(${formatFloat(this.#longitude, decimals)},${formatFloat(this.#latitude, decimals)})`;
  }

  private static normalizeLongitude(lon: number): number {
    // Wrap into (-180, 180]
    const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;

    // Special case: map -180 to +180 to satisfy the interval (-180, 180]
    return wrapped === -180 ? 180 : wrapped;
  }

  private static normalizeLatitude(lat: number) {
    // Wrap into (-180, 180]
    const wrapped = ((((lat + 180) % 360) + 360) % 360) - 180;

    if (wrapped > 90) {
      return { normalizedLatitude: 180 - wrapped, flipLongitude: true };
    }
    if (wrapped < -90) {
      return { normalizedLatitude: -180 - wrapped, flipLongitude: true };
    }

    return { normalizedLatitude: wrapped, flipLongitude: false };
  }

  private static toDDM(value: number) {
    const abs = Math.abs(value);
    const d = Math.floor(abs);
    const m = (abs - d) * 60;

    return { d, m };
  }

  private static toDMS(value: number) {
    const { d, m: minFloat } = LatLon.toDDM(value);

    const m = Math.floor(minFloat);
    const s = (minFloat - m) * 60;

    return { d, m, s };
  }

  public static parse(input: string): LatLon {
    const normalized = normalizeInput(input);
    const [rawFirst, rawSecond] = splitCoordinatePair(normalized);

    const first = parseSingleCoordinate(rawFirst);
    const second = parseSingleCoordinate(rawSecond);

    let lat: number;
    let lon: number;

    if (first.hemisphere && second.hemisphere) {
      const firstIsLat = first.hemisphere === "N" || first.hemisphere === "S";
      const secondIsLat =
        second.hemisphere === "N" || second.hemisphere === "S";

      if (firstIsLat === secondIsLat) {
        throw new Error(`Invalid hemisphere combination: ${input}`);
      }

      if (firstIsLat) {
        lat = first.value;
        lon = second.value;
      } else {
        lon = first.value;
        lat = second.value;
      }
    } else if (first.hemisphere || second.hemisphere) {
      throw new Error(`Incomplete hemisphere specification: ${input}`);
    } else {
      lat = first.value;
      lon = second.value;
    }

    if (lat < -90 || lat > 90) {
      throw new Error(`Latitude out of range (-90 to 90): ${lat}`);
    }
    if (lon < -180 || lon > 180) {
      throw new Error(`Longitude out of range (-180 to 180): ${lon}`);
    }

    return new LatLon(lon, lat);
  }
}

type Hemisphere = "N" | "S" | "E" | "W";

interface ParsedComponent {
  value: number;
  hemisphere: Hemisphere | null;
}

function normalizeInput(raw: string): string {
  if (!raw || typeof raw !== "string") {
    throw new Error("Empty coordinate input");
  }

  let s = raw
    .trim()
    // Unicode whitespace -> ASCII space
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\t\r\n]+/g, " ")
    // Unicode minus / en-dash / em-dash -> ASCII hyphen-minus
    .replace(/[\u2212\u2013\u2014]/g, "-")
    // Full direction words -> single-letter hemispheres
    .replace(/\bnorth\b/gi, "N")
    .replace(/\bsouth\b/gi, "S")
    .replace(/\beast\b/gi, "E")
    .replace(/\bwest\b/gi, "W")
    // Full/abbreviated unit words -> symbols
    .replace(
      /(?<=\d|\s)(?:degrees?|degs?)(?=\s|\d|$|[,;/]|[NSEWnsew]\b)/gi,
      "°",
    )
    .replace(
      /(?<=\d|\s)(?:minutes?|mins?)(?=\s|\d|$|[,;/]|[NSEWnsew]\b)/gi,
      "'",
    )
    .replace(
      /(?<=\d|\s)(?:seconds?|secs?)(?=\s|\d|$|[,;/]|[NSEWnsew]\b)/gi,
      '"',
    )
    // Alternative degree symbols -> °
    .replace(/[º˚⁰]/g, "°")
    // Alternative minute/single-quote symbols -> '
    .replace(/[′’‘ʼ´`ʹ]/g, "'")
    // Alternative second/double-quote symbols -> "
    .replace(/[″”“˝‟〃]/g, '"')
    // Doubled single-quotes (e.g. LatLon.print("dms") output `53°23'24''N`) -> "
    .replace(/''/g, '"')
    // Single-letter d/m unit markers attached to digits
    .replace(/(?<=\d)[dD](?=\s|\d|['"]|[NSEWnsew]|[,;/]|$)/g, "°")
    .replace(/(?<=\d)[mM](?=\s|\d|"|[NSEWnsew]|[,;/]|$)/g, "'")
    // Tighten spaces before unit symbols so e.g. `53 ° 23 ' 24 "` -> `53° 23' 24"`
    .replace(/\s+([°'"])/g, "$1")
    .trim();

  if (!s) {
    throw new Error("Empty coordinate input");
  }

  s = normalizeSecondsUnit(s);

  // Uppercase all remaining hemisphere indicators
  s = s.replace(/[nsew]/g, (ch) => ch.toUpperCase());

  // Fail fast on unexpected characters (lets UTM/MGRS fall through cleanly)
  if (/[^0-9.,+\-:;/°'"NSEW ]/.test(s)) {
    throw new Error(`Unsupported characters in coordinate: ${raw}`);
  }

  return s;
}

/**
 * Converts `s`/`S` unit markers representing seconds into `"` without
 * clobbering South hemisphere indicators (e.g. `53°23'24.5S 13°07'28.1E`
 * or `53s 13e`).
 */
function normalizeSecondsUnit(s: string): string {
  const letters = s.match(/[NSEWnsew]/g) ?? [];
  if (letters.length === 0) {
    return s;
  }

  const secondsAfterMinute =
    /('\s*\d+(?:[.,]\d+)?)\s*[sS](?=\s*[NSEWnsew]?[\s,;/]|$|\s*[NSEWnsew])/g;
  const candidateMatches = [...s.matchAll(secondsAfterMinute)];
  if (candidateMatches.length === 0) {
    return s;
  }

  const hasEastWest = letters.some((ch) => /[EWew]/.test(ch));
  const hasNorth = letters.some((ch) => /[Nn]/.test(ch));
  const southCount = letters.filter((ch) => /[Ss]/.test(ch)).length;

  // Case 1: Only `s`/`S` letters after minute markers and no E/W -> seconds in unsigned DMS
  if (!hasEastWest && !hasNorth && candidateMatches.length === southCount) {
    return s.replace(secondsAfterMinute, '$1"');
  }

  // Case 2: More than 2 direction letters total -> `s`/`S` after minutes are seconds
  if (letters.length > 2) {
    let remaining = letters.length;
    return s.replace(secondsAfterMinute, (full, prefix: string) => {
      if (remaining > 2) {
        remaining--;
        return `${prefix}"`;
      }
      return full;
    });
  }

  return s;
}

function splitCoordinatePair(s: string): [string, string] {
  // 1. Explicit semicolon or slash separator
  if (/[;/]/.test(s)) {
    const parts = s
      .split(/[;/]/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length !== 2) {
      throw new Error(`Expected 2 coordinates separated by ';' or '/': ${s}`);
    }
    return [parts[0], parts[1]];
  }

  // 2. Hemisphere-guided splitting when exactly two hemisphere letters are present
  const hemMatches = [...s.matchAll(/[NSEW]/g)];
  if (hemMatches.length === 1) {
    throw new Error(`Incomplete hemisphere specification: ${s}`);
  }
  if (hemMatches.length > 2) {
    throw new Error(`Too many hemisphere indicators: ${s}`);
  }

  if (hemMatches.length === 2) {
    const firstIdx = hemMatches[0].index!;
    const secondIdx = hemMatches[1].index!;
    const isPrefix = firstIdx === 0;
    const secondFollowedByValue = /^[NSEW]\s*[+\-]?\d/.test(s.slice(secondIdx));

    if (isPrefix && secondFollowedByValue) {
      const a = s
        .slice(0, secondIdx)
        .replace(/[\s,]+$/, "")
        .trim();
      const b = s.slice(secondIdx).trim();
      if (a && b) return [a, b];
    } else if (!isPrefix) {
      const a = s.slice(0, firstIdx + 1).trim();
      const b = s
        .slice(firstIdx + 1)
        .replace(/^[\s,]+/, "")
        .trim();
      if (a && b) return [a, b];
    }
  }

  // 3. Comma followed by whitespace (supports decimal commas like `53,39, 13,12`)
  if (/,\s+/.test(s)) {
    const parts = s
      .split(/,\s+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 2) {
      return [parts[0], parts[1]];
    }
    throw new Error(`Expected 2 coordinates: ${s}`);
  }

  // 4. Bare comma separator (if exactly one comma exists)
  const commas = s.match(/,/g) ?? [];
  if (commas.length === 1) {
    const parts = s
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 2) {
      return [parts[0], parts[1]];
    }
  }

  // Treat remaining commas between digits as decimal separators
  const cleaned = s.replace(/(?<=\d),(?=\d)/g, ".");

  // 5. Split before the second degree symbol when both halves use `°`
  const degMatches = [...cleaned.matchAll(/°/g)];
  if (degMatches.length === 2) {
    const secondDegIdx = degMatches[1].index!;
    const prefixStart = cleaned
      .slice(0, secondDegIdx)
      .search(/[NSEW]?[+\-]?\d+(?:\.\d+)?$/);
    if (prefixStart > 0) {
      const a = cleaned.slice(0, prefixStart).trim();
      const b = cleaned.slice(prefixStart).trim();
      if (a && b) return [a, b];
    }
  }

  // 6. Whitespace-delimited token grouping (2=DD or delimited, 4=DDM, 6=DMS)
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 2) {
    return [tokens[0], tokens[1]];
  }
  if (tokens.length === 4) {
    return [`${tokens[0]} ${tokens[1]}`, `${tokens[2]} ${tokens[3]}`];
  }
  if (tokens.length === 6) {
    return [
      `${tokens[0]} ${tokens[1]} ${tokens[2]}`,
      `${tokens[3]} ${tokens[4]} ${tokens[5]}`,
    ];
  }

  throw new Error(`Unable to split coordinate pair: ${s}`);
}

function parseSingleCoordinate(rawPart: string): ParsedComponent {
  // Convert unambiguous decimal commas within the half
  let s = rawPart.trim().replace(/(?<=\d),(?=\d)/g, ".");
  if (!s) {
    throw new Error("Empty coordinate component");
  }

  let hemisphere: Hemisphere | null = null;

  const leadingHem = s.match(/^([NSEW])\s*(.*)$/);
  if (leadingHem) {
    hemisphere = leadingHem[1] as Hemisphere;
    s = leadingHem[2].trim();
  } else {
    const trailingHem = s.match(/^(.*?)\s*([NSEW])$/);
    if (trailingHem) {
      hemisphere = trailingHem[2] as Hemisphere;
      s = trailingHem[1].trim();
    }
  }

  if (!s || /[NSEW]/.test(s)) {
    throw new Error(`Invalid hemisphere placement: ${rawPart}`);
  }

  let sign: 1 | -1 | null = null;
  const signMatch = s.match(/^([+-])\s*(.*)$/);
  if (signMatch) {
    sign = signMatch[1] === "-" ? -1 : 1;
    s = signMatch[2].trim();
  }

  if (sign === -1 && hemisphere !== null) {
    throw new Error(`Cannot combine negative sign with hemisphere: ${rawPart}`);
  }

  if (!s || /^[+-]/.test(s)) {
    throw new Error(`Invalid numeric value: ${rawPart}`);
  }

  // Reject trailing delimiters such as `53:` or `53-`
  if (/[:\-]$/.test(s)) {
    throw new Error(`Trailing delimiter in coordinate: ${rawPart}`);
  }

  // Compact packed format (e.g. `532324N`, `0130728E`, `5323.4N`)
  if (hemisphere !== null && /^\d+(?:\.\d+)?$/.test(s)) {
    const dotIdx = s.indexOf(".");
    const intPart = dotIdx === -1 ? s : s.slice(0, dotIdx);
    const fracPart = dotIdx === -1 ? "" : s.slice(dotIdx);
    const isLat = hemisphere === "N" || hemisphere === "S";

    const compactValue = parseCompact(intPart, fracPart, isLat);
    if (compactValue !== null) {
      return {
        value:
          hemisphere === "S" || hemisphere === "W"
            ? -compactValue
            : compactValue,
        hemisphere,
      };
    }

    throw new Error(`Invalid compact coordinate: ${rawPart}`);
  }

  // Normalize whitespace after unit symbols before structural checks
  const normalizedUnits = s
    .replace(/°\s*/g, "°")
    .replace(/'\s*/g, "'")
    .replace(/"\s*/g, '"');

  // Validate unit symbol counts and descending order (° -> ' -> ")
  const degCount = (normalizedUnits.match(/°/g) ?? []).length;
  const minCount = (normalizedUnits.match(/'/g) ?? []).length;
  const secCount = (normalizedUnits.match(/"/g) ?? []).length;

  if (degCount > 1 || minCount > 1 || secCount > 1) {
    throw new Error(`Duplicate unit symbol in coordinate: ${rawPart}`);
  }

  const degPos = normalizedUnits.indexOf("°");
  const minPos = normalizedUnits.indexOf("'");
  const secPos = normalizedUnits.indexOf('"');
  if (
    (degPos !== -1 && minPos !== -1 && degPos > minPos) ||
    (degPos !== -1 && secPos !== -1 && degPos > secPos) ||
    (minPos !== -1 && secPos !== -1 && minPos > secPos)
  ) {
    throw new Error(`Unit symbols out of order: ${rawPart}`);
  }

  // Require matching structural tokens with valid delimiters
  if (
    !/^(\d+(?:\.\d+)?)(?:([°:\-\s]+)(\d+(?:\.\d+)?)(?:([':\-\s]+)(\d+(?:\.\d+)?)"?)?)?(°|'|")?$/.test(
      normalizedUnits,
    )
  ) {
    throw new Error(`Invalid coordinate format: ${rawPart}`);
  }

  const tokens = normalizedUnits.split(/[°'":\-\s]+/).filter(Boolean);

  if (tokens.length < 1 || tokens.length > 3) {
    throw new Error(`Invalid number of coordinate parts: ${rawPart}`);
  }
  if (tokens.some((t) => !/^\d+(?:\.\d+)?$/.test(t))) {
    throw new Error(`Non-numeric coordinate part: ${rawPart}`);
  }

  // Guard unit symbol vs part count mismatch (e.g. `53'` or `53° 24"`)
  if (secCount === 1 && tokens.length !== 3) {
    throw new Error(
      `Seconds symbol requires degrees, minutes, and seconds: ${rawPart}`,
    );
  }
  if (minCount === 1 && tokens.length < 2) {
    throw new Error(`Minutes symbol requires degrees and minutes: ${rawPart}`);
  }

  // Ensure unit markers sit at the end of their own component
  if (secPos !== -1 && secPos !== normalizedUnits.length - 1) {
    throw new Error(`Seconds symbol must be at the end: ${rawPart}`);
  }
  if (
    minPos !== -1 &&
    tokens.length === 2 &&
    minPos !== normalizedUnits.length - 1
  ) {
    throw new Error(`Minutes symbol must follow minutes: ${rawPart}`);
  }
  if (
    degPos !== -1 &&
    tokens.length === 1 &&
    degPos !== normalizedUnits.length - 1
  ) {
    throw new Error(`Degree symbol must follow degrees: ${rawPart}`);
  }

  const absValue = dmsToDecimal(tokens);
  const isNegative =
    hemisphere === "S" ||
    hemisphere === "W" ||
    (hemisphere === null && sign === -1);

  return {
    value: isNegative ? -absValue : absValue,
    hemisphere,
  };
}

function parseCompact(
  intPart: string,
  fracPart: string,
  isLat: boolean,
): number | null {
  const degLen = isLat ? 2 : 3;
  const len = intPart.length;

  if (len <= degLen) {
    return Number(`${intPart}${fracPart}`);
  }
  if (len === degLen + 2) {
    const d = intPart.slice(0, degLen);
    const m = `${intPart.slice(degLen)}${fracPart}`;
    return dmsToDecimal([d, m]);
  }
  if (len === degLen + 4) {
    const d = intPart.slice(0, degLen);
    const m = intPart.slice(degLen, degLen + 2);
    const sec = `${intPart.slice(degLen + 2)}${fracPart}`;
    return dmsToDecimal([d, m, sec]);
  }
  return null;
}

function dmsToDecimal(tokens: string[]): number {
  if (tokens.length === 1) {
    const deg = Number(tokens[0]);
    if (!Number.isFinite(deg)) {
      throw new Error(`Invalid degree value: ${tokens[0]}`);
    }
    return deg;
  }

  if (!/^\d+$/.test(tokens[0])) {
    throw new Error(
      `Degrees must be an integer when minutes are present: ${tokens[0]}`,
    );
  }
  const deg = Number(tokens[0]);
  const min = Number(tokens[1]);
  if (!Number.isFinite(deg) || !Number.isFinite(min) || min < 0 || min >= 60) {
    throw new Error(`Minutes out of range [0, 60): ${tokens[1]}`);
  }

  if (tokens.length === 2) {
    return deg + min / 60;
  }

  if (!/^\d+$/.test(tokens[1])) {
    throw new Error(
      `Minutes must be an integer when seconds are present: ${tokens[1]}`,
    );
  }
  const sec = Number(tokens[2]);
  if (!Number.isFinite(sec) || sec < 0 || sec >= 60) {
    throw new Error(`Seconds out of range [0, 60): ${tokens[2]}`);
  }

  return deg + min / 60 + sec / 3600;
}
