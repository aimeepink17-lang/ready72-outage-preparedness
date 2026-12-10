const FEED_URL = "https://www.met.ie/Open_Data/json/warning_IRELAND.json";
const CAP_BASE = "https://cap.met.ie/";
const FORECAST_URL = "https://openaccess.pf.api.met.ie/metno-wdb2ts/locationforecast";
const OPENAI_RESPONSES = "https://api.openai.com/v1/responses";
const MAX_AI_CALLS = 100;
const FORECAST_HORIZON_HOURS = 240;
const FORECAST_SOON_HOURS = 72;
const FORECAST_PLANNING_GUST_KMH = 75;
const FORECAST_PLANNING_RAIN_6H_MM = 15;
const FORECAST_PLANNING_RAIN_24H_MM = 25;
const SUPPORTED_LEVELS = new Set(["yellow", "orange", "red"]);
const HAZARDS = new Map([
  ["wind", "wind"], ["rain", "rain"], ["thunderstorm", "thunderstorm"],
  ["snow", "snow/ice"], ["snow-ice", "snow/ice"], ["snow/ice", "snow/ice"],
  ["ice", "snow/ice"], ["low-temperature", "snow/ice"]
]);
const COUNTY_NAMES = [
  "Carlow", "Cavan", "Clare", "Cork", "Donegal", "Dublin", "Galway", "Kerry",
  "Kildare", "Kilkenny", "Laois", "Leitrim", "Limerick", "Longford", "Louth",
  "Mayo", "Meath", "Monaghan", "Offaly", "Roscommon", "Sligo", "Tipperary",
  "Waterford", "Westmeath", "Wexford", "Wicklow"
];
// Approximate area centroids calculated from the county boundary GeoJSON in work/counties-2019-20m.geojson.
// A user's permitted browser location replaces this reference point for the point forecast only.
const COUNTY_FORECAST_POINTS = {
  Carlow: { lat: 52.7295, lon: -6.8231 }, Cavan: { lat: 53.9949, lon: -7.3524 },
  Clare: { lat: 52.8404, lon: -9.0428 }, Cork: { lat: 51.9169, lon: -8.8352 },
  Donegal: { lat: 54.9227, lon: -7.9055 }, Dublin: { lat: 53.3922, lon: -6.2844 },
  Galway: { lat: 53.3628, lon: -8.9510 }, Kerry: { lat: 52.1192, lon: -9.7225 },
  Kildare: { lat: 53.1906, lon: -6.8185 }, Kilkenny: { lat: 52.5742, lon: -7.2333 },
  Laois: { lat: 52.9837, lon: -7.3559 }, Leitrim: { lat: 54.1400, lon: -8.0227 },
  Limerick: { lat: 52.4959, lon: -8.7497 }, Longford: { lat: 53.7126, lon: -7.7251 },
  Louth: { lat: 53.9097, lon: -6.4140 }, Mayo: { lat: 53.9241, lon: -9.3844 },
  Meath: { lat: 53.6315, lon: -6.7320 }, Monaghan: { lat: 54.1552, lon: -6.9235 },
  Offaly: { lat: 53.2079, lon: -7.6003 }, Roscommon: { lat: 53.7237, lon: -8.2465 },
  Sligo: { lat: 54.1575, lon: -8.6235 }, Tipperary: { lat: 52.6433, lon: -7.9580 },
  Waterford: { lat: 52.1735, lon: -7.5971 }, Westmeath: { lat: 53.5286, lon: -7.4432 },
  Wexford: { lat: 52.4599, lon: -6.5715 }, Wicklow: { lat: 52.9788, lon: -6.3725 }
};
const FIPS_TO_COUNTY = new Map([
  ["EI01", "Carlow"], ["EI02", "Cavan"], ["EI03", "Clare"], ["EI04", "Cork"],
  ["EI06", "Donegal"], ["EI07", "Dublin"], ["EI10", "Galway"], ["EI11", "Kerry"],
  ["EI12", "Kildare"], ["EI13", "Kilkenny"], ["EI14", "Leitrim"], ["EI15", "Laois"],
  ["EI16", "Limerick"], ["EI18", "Longford"], ["EI19", "Louth"], ["EI20", "Mayo"],
  ["EI21", "Meath"], ["EI22", "Monaghan"], ["EI23", "Offaly"], ["EI24", "Roscommon"],
  ["EI25", "Sligo"], ["EI26", "Tipperary"], ["EI27", "Waterford"], ["EI29", "Westmeath"],
  ["EI30", "Wexford"], ["EI31", "Wicklow"]
]);

export class UsageCounter {
  constructor(state) { this.storage = state.storage; }
  async fetch() {
    const allowed = await this.storage.transaction(async (tx) => {
      const used = await tx.get("used") ?? 0;
      if (used >= MAX_AI_CALLS) return false;
      await tx.put("used", used + 1);
      return true;
    });
    return new Response(null, { status: allowed ? 204 : 429 });
  }
}

function normalized(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/^\s*(county|co\.)\s+/, "").replace(/\s+/g, " ").trim();
}

function canonicalCounty(value) {
  const key = normalized(value).replace(/\s+city$/, "").replace(/\s+county$/, "");
  if (["dun laoghaire-rathdown", "fingal", "south dublin", "dublin city", "postal districts"].includes(key)) return "Dublin";
  if (key === "galway city" || key === "galway county") return "Galway";
  if (key === "cork city and county" || key === "cork county") return "Cork";
  if (key === "limerick city and county") return "Limerick";
  if (key === "waterford city and county") return "Waterford";
  return COUNTY_NAMES.find((name) => normalized(name) === key) || null;
}

function parseCsvRows(input) {
  const source = String(input || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (field.length || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  if (rows.length < 2) throw new Error("Sheet CSV has no data rows");
  const headers = rows[0].map((x) => x.trim().toLowerCase());
  return rows.slice(1).filter((values) => values.some((v) => v.trim() !== "")).map((values) => {
    const out = {};
    headers.forEach((header, i) => { out[header] = String(values[i] || "").trim(); });
    return out;
  });
}

function parseCsv(input) {
  const rows = parseCsvRows(input);
  const required = ["county", "fault_events_2021_24", "fault_rate_per_10000_meter_years", "historical_rate_rank", "historical_rate_rank_2021_23_sensitivity", "annual_top5_appearances", "customer_interruption_instances", "fault_events_over_72h", "notes", "live_override", "campaign_capacity_slots", "campaign_surge_slots", "resource_override"];
  if (!required.every((name) => Object.hasOwn(rows[0] || {}, name))) throw new Error("County Sheet is missing a required column");
  return rows;
}

// Published Google Sheets CSVs may contain display-formatted numbers such as
// "5,246". Remove grouping separators before numeric validation/calculation.
function sheetNumber(value) {
  const text = String(value ?? "").trim();
  if (!text) return Number.NaN;
  return Number(text.replace(/,/g, ""));
}

function parseSeasonalCsv(input) {
  const rows = parseCsvRows(input);
  const required = ["county", "season", "fault_events_2021_24", "fault_rate_per_10000_season_meter_years", "fault_rate_rank_2021_24", "fault_rate_rank_2021_23_sensitivity", "customer_interruption_instances", "instances_per_10000_season_meter_years", "instances_rank_2021_24", "instances_rank_2021_23_sensitivity", "fault_events_over_72h", "over72_rate_per_10000_season_meter_years", "over72_rank_2021_24", "over72_rank_2021_23_sensitivity", "customer_hours_lost", "customer_hours_rate_per_10000_season_meter_years", "customer_hours_rank_2021_24", "customer_hours_rank_2021_23_sensitivity", "priority_mean_rank_2021_24", "priority_rank_2021_24", "priority_mean_rank_2021_23_sensitivity", "priority_rank_2021_23_sensitivity"];
  if (!required.every((name) => Object.hasOwn(rows[0] || {}, name))) throw new Error("Seasonal Evidence Sheet is missing a required column");
  return rows;
}

function parseWarningEvidence(input) {
  const rows = parseCsvRows(input);
  const required = ["hazard", "warning_level", "warning_periods_count", "rate_ratio_warning_vs_outside", "interpretation_note"];
  if (!required.every((name) => Object.hasOwn(rows[0] || {}, name))) throw new Error("Warning Evidence Sheet is missing a required column");
  const numericColumns = ["warning_periods_count", "meter_weighted_county_hour_share_pct", "fault_starts_in_warning_periods", "fault_rate_per_10000_meter_hours_during_warning", "fault_starts_outside_category_warning", "fault_rate_per_10000_meter_hours_outside_category_warning", "rate_ratio_warning_vs_outside", "median_fault_duration_hours_during_warning", "p90_fault_duration_hours_during_warning", "fault_events_over_72h_during_warning"];
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key, numericColumns.includes(key) ? sheetNumber(value) : value])));
}

function xmlDecode(value) {
  return String(value || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function extractAreaDescriptions(xml) {
  const results = [];
  const re = /<(?:[\w.-]+:)?areaDesc\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?areaDesc\s*>/gi;
  for (const match of xml.matchAll(re)) {
    const value = xmlDecode(match[1].replace(/<[^>]*>/g, "").trim());
    if (value) results.push(value);
  }
  return results;
}

function warningBase(item, now) {
  const issued = Date.parse(item.issued || "");
  const onset = Date.parse(item.onset || "");
  const expiry = Date.parse(item.expiry || "");
  const level = String(item.level || "").toLowerCase();
  const rawType = String(item.type || "").trim().toLowerCase();
  const hazard = HAZARDS.get(rawType) || null;
  const status = String(item.status || "Warning").toLowerCase();
  const valid = Number.isFinite(issued) && Number.isFinite(expiry) && issued <= now && now < expiry;
  return {
    id: String(item.id || item.capId || ""), cap_id: String(item.capId || ""),
    type: String(item.type || ""), hazard, level, severity: String(item.severity || ""),
    status: String(item.status || "Warning"), issued: item.issued || null, onset: item.onset || null,
    expiry: item.expiry || null, headline: String(item.headline || ""), description: String(item.description || ""), valid,
    regions: Array.isArray(item.regions) ? item.regions.map(String) : [],
    onset_state: Number.isFinite(onset) && now < onset ? "upcoming" : "onset_reached",
    relevant_type: Boolean(hazard), qualifying: valid && SUPPORTED_LEVELS.has(level) && Boolean(hazard) && status === "warning"
  };
}

export async function loadWarnings(now, env = {}) {
  const response = await fetch(FEED_URL, { headers: { "Accept": "application/json" }, cf: { cacheTtl: 0, cacheEverything: false } });
  if (!response.ok) throw new Error(`Met Eireann warning feed returned HTTP ${response.status}`);
  if (!(response.headers.get("content-type") || "").toLowerCase().includes("json")) throw new Error("Met Eireann warning feed returned an unexpected content type");
  const ageSeconds = Number(response.headers.get("age"));
  const responseDate = Date.parse(response.headers.get("date") || "");
  if ((Number.isFinite(ageSeconds) && ageSeconds > 300) || (Number.isFinite(responseDate) && now - responseDate > 300_000)) {
    throw new Error("Met Eireann warning feed appears stale; no current recommendation was produced");
  }
  const body = await response.json();
  if (!Array.isArray(body)) throw new Error("Met Eireann warning feed was not a JSON list");
  const output = [];
  for (const item of body) {
    if (!item || typeof item !== "object") throw new Error("Met Eireann feed contains a malformed warning record");
    const warning = warningBase(item, now);
    if (!warning.qualifying) { output.push({ ...warning, counties: [], area_descriptions: [] }); continue; }
    if (warning.regions.length) {
      const uniqueCodes = [...new Set(warning.regions.map((code) => code.toUpperCase()))];
      const unknownCodes = uniqueCodes.filter((code) => !FIPS_TO_COUNTY.has(code));
      const counties = unknownCodes.length ? [] : [...new Set(uniqueCodes.map((code) => FIPS_TO_COUNTY.get(code)))];
      const areas = warning.regions.map((code) => FIPS_TO_COUNTY.get(code.toUpperCase()) || `Unmapped region ${code}`);
      output.push({ ...warning, counties, area_descriptions: areas });
      continue;
    }
    if (!warning.cap_id) throw new Error("An eligible warning has no county regions or linked CAP record");
    const capUrl = /^https?:\/\//i.test(warning.cap_id) ? warning.cap_id : `${CAP_BASE}${encodeURIComponent(warning.cap_id)}.xml`;
    const capResponse = await fetch(capUrl, { headers: { "Accept": "application/xml,text/xml" }, cf: { cacheTtl: 0, cacheEverything: false } });
    if (!capResponse.ok) throw new Error(`CAP area lookup failed (HTTP ${capResponse.status})`);
    const xml = await capResponse.text();
    const areas = extractAreaDescriptions(xml);
    if (!areas.length) throw new Error(`CAP area details could not be read for warning ${warning.id || warning.type}`);
    const counties = [...new Set(areas.flatMap((area) => area.split(",").flatMap((part) => normalized(part) === "ireland" ? COUNTY_NAMES : [canonicalCounty(part)]).filter(Boolean)))];
    output.push({ ...warning, counties, area_descriptions: areas, cap_url: capUrl });
  }
  return { warnings: output, checkedAt: new Date(now).toISOString(), cacheControl: response.headers.get("cache-control") || "not supplied", lastModified: response.headers.get("last-modified") || null };
}

function xmlAttributes(source) {
  const attributes = {};
  for (const match of String(source || "").matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)) attributes[match[1].toLowerCase()] = xmlDecode(match[2]);
  return attributes;
}

function xmlTagAttributes(source, tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(source || "").match(new RegExp(`<(?:(?:[\\w.-]+):)?${escaped}\\b([^>]*)\\/?\\s*>`, "i"));
  return match ? xmlAttributes(match[1]) : {};
}

export function parseForecastXml(xml, receivedAt) {
  const grouped = new Map();
  const timePattern = /<(?:[\w.-]+:)?time\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?time\s*>/gi;
  for (const match of String(xml || "").matchAll(timePattern)) {
    const time = xmlAttributes(match[1]);
    const from = time.from || time.to || "";
    const to = time.to || time.from || "";
    const validAt = to;
    const epoch = Date.parse(validAt);
    if (!Number.isFinite(epoch) || epoch < receivedAt - 60 * 60 * 1000 || epoch > receivedAt + FORECAST_HORIZON_HOURS * 60 * 60 * 1000) continue;
    const body = match[2];
    const temperature = Number(xmlTagAttributes(body, "temperature").value);
    const wind = Number(xmlTagAttributes(body, "windSpeed").mps);
    const gust = Number(xmlTagAttributes(body, "windGust").mps);
    const precipitation = Number(xmlTagAttributes(body, "precipitation").value);
    const symbol = xmlTagAttributes(body, "symbol");
    const period = grouped.get(validAt) || { valid_at: validAt, from, to: validAt,
      temperature_c: null, wind_kmh: null, wind_gust_kmh: null, precipitation_mm: null, conditions: null };
    if (Date.parse(from) < Date.parse(period.from)) period.from = from;
    if (Number.isFinite(temperature)) period.temperature_c = temperature;
    if (Number.isFinite(wind)) period.wind_kmh = Math.round(wind * 3.6 * 10) / 10;
    if (Number.isFinite(gust)) period.wind_gust_kmh = Math.round(gust * 3.6 * 10) / 10;
    if (Number.isFinite(precipitation)) period.precipitation_mm = precipitation;
    if (symbol.name || symbol.id) period.conditions = symbol.name || symbol.id;
    grouped.set(validAt, period);
  }
  const sorted = [...grouped.values()].sort((a, b) => Date.parse(a.valid_at) - Date.parse(b.valid_at));
  if (!sorted.length) throw new Error("Met Eireann forecast response contained no usable forecast periods");
  return sorted.slice(0, 500);
}

export async function loadForecast(point, now, env = {}) {
  if (env.TEST_FORECAST_PERIODS !== undefined) {
    return { source: FORECAST_URL, checkedAt: new Date(now).toISOString(), validThrough: env.TEST_FORECAST_VALID_THROUGH || null, periods: env.TEST_FORECAST_PERIODS, location_basis: point.basis };
  }
  const url = `${FORECAST_URL}?lat=${encodeURIComponent(point.lat.toFixed(4))};long=${encodeURIComponent(point.lon.toFixed(4))}`;
  const response = await fetch(url, { headers: { "Accept": "application/xml,text/xml" }, signal: AbortSignal.timeout(12000), cf: { cacheTtl: 0, cacheEverything: false } });
  if (!response.ok) throw new Error(`Met Eireann forecast API returned HTTP ${response.status}`);
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!/(xml|text)/.test(contentType)) throw new Error("Met Eireann forecast API returned an unexpected content type");
  const xml = await response.text();
  if (/<(?:[\w.-]+:)?error\b/i.test(xml) || /exception/i.test(xml.slice(0, 1000))) throw new Error("Met Eireann forecast API returned an error document");
  const created = xml.match(/<(?:[\w.-]+:)?weatherdata\b[^>]*\bcreated=["']([^"']+)["']/i)?.[1] || null;
  return {
    source: FORECAST_URL,
    checkedAt: new Date(now).toISOString(),
    updatedAt: created,
    validThrough: null,
    periods: parseForecastXml(xml, now),
    location_basis: point.basis
  };
}

function forecastPoint(body, county) {
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (body.latitude !== undefined || body.longitude !== undefined) {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < 51 || latitude > 56 || longitude < -11 || longitude > -5) {
      throw new Error("Location must be within Ireland; choose a county or allow browser location");
    }
    return { lat: latitude, lon: longitude, basis: "browser location provided for this request; not stored" };
  }
  const point = COUNTY_FORECAST_POINTS[county];
  return { ...point, basis: `approximate ${county} county reference point` };
}

function maxRainWindow(periods, windowHours, now, horizonEnd) {
  const intervals = periods.map((period) => ({
    start: Date.parse(period.from || ""),
    end: Date.parse(period.to || period.valid_at || ""),
    rain: Number(period.precipitation_mm),
    period
  })).filter((item) => item.period.precipitation_mm !== null && item.period.precipitation_mm !== undefined && item.period.precipitation_mm !== "" && Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start && Number.isFinite(item.rain))
    .sort((a, b) => a.start - b.start);
  let best = null;
  const toleranceMs = 60 * 1000;
  for (const last of intervals) {
    const end = last.end;
    const start = end - windowHours * 60 * 60 * 1000;
    if (end < now || end > horizonEnd || start < now - toleranceMs) continue;
    let cursor = start;
    let total = 0;
    let complete = true;
    for (const interval of intervals) {
      if (interval.end <= start + toleranceMs || interval.start >= end - toleranceMs) continue;
      if (Math.abs(interval.start - cursor) > toleranceMs || interval.end > end + toleranceMs) { complete = false; break; }
      cursor = interval.end;
      total += interval.rain;
      if (Math.abs(cursor - end) <= toleranceMs) break;
    }
    if (!complete || Math.abs(cursor - end) > toleranceMs) continue;
    if (!best || total > best.mm) best = { mm: Math.round(total * 10) / 10, from: new Date(start).toISOString(), to: new Date(end).toISOString() };
  }
  return best;
}

function summarizeCampaignForecast(forecast, now) {
  const horizonEnd = now + FORECAST_HORIZON_HOURS * 60 * 60 * 1000;
  const periods = (forecast?.periods || []).filter((period) => {
    const time = Date.parse(period.to || period.valid_at || period.from || "");
    return Number.isFinite(time) && time >= now - 60 * 60 * 1000 && time <= horizonEnd;
  }).sort((a, b) => Date.parse(a.valid_at || a.from) - Date.parse(b.valid_at || b.from));
  if (!periods.length) return { available: false, timing: "Forecast unavailable", signal_level: 0, signal_reason: forecast?.error || "No usable county forecast periods were returned.", checked_at_utc: forecast?.checkedAt || null, source: forecast?.source || FORECAST_URL };
  const maxima = (key) => periods.filter((period) => period[key] !== null && period[key] !== undefined && period[key] !== "" && Number.isFinite(Number(period[key]))).reduce((best, period) => !best || Number(period[key]) > Number(best[key]) ? period : best, null);
  const maxGust = maxima("wind_gust_kmh");
  const maxPrecip = maxima("precipitation_mm");
  const rain6h = maxRainWindow(periods, 6, now, horizonEnd);
  const rain24h = maxRainWindow(periods, 24, now, horizonEnd);
  const triggers = [];
  for (const period of periods) {
    if (period.wind_gust_kmh !== null && period.wind_gust_kmh !== undefined && Number(period.wind_gust_kmh) >= FORECAST_PLANNING_GUST_KMH) triggers.push({ type: "gust", at: period.from || period.valid_at || period.to, value: Number(period.wind_gust_kmh), reason: `gust ${Number(period.wind_gust_kmh).toLocaleString()} km/h` });
  }
  if (rain6h && rain6h.mm >= FORECAST_PLANNING_RAIN_6H_MM) triggers.push({ type: "rain_6h", at: rain6h.from, value: rain6h.mm, reason: `${rain6h.mm.toLocaleString()} mm rain over 6 hours (${rain6h.from} to ${rain6h.to})` });
  if (rain24h && rain24h.mm >= FORECAST_PLANNING_RAIN_24H_MM) triggers.push({ type: "rain_24h", at: rain24h.from, value: rain24h.mm, reason: `${rain24h.mm.toLocaleString()} mm rain over 24 hours (${rain24h.from} to ${rain24h.to})` });
  triggers.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const trigger = triggers[0];
  const shared = {
    available: true,
    weather_review: Boolean(trigger),
    review_reasons: triggers.map(({ type, at, value, reason }) => ({ type, at, value, reason })),
    max_gust_kmh: maxGust ? Number(maxGust.wind_gust_kmh) : null, max_gust_at: maxGust?.valid_at || maxGust?.from || null,
    max_precipitation_mm: maxPrecip ? Number(maxPrecip.precipitation_mm) : null, max_precipitation_at: maxPrecip?.valid_at || maxPrecip?.from || null,
    max_rain_6h_mm: rain6h?.mm ?? null, max_rain_6h_from: rain6h?.from ?? null, max_rain_6h_to: rain6h?.to ?? null,
    max_rain_24h_mm: rain24h?.mm ?? null, max_rain_24h_from: rain24h?.from ?? null, max_rain_24h_to: rain24h?.to ?? null,
    through: periods.at(-1)?.to || periods.at(-1)?.valid_at || periods.at(-1)?.from || null,
    checked_at_utc: forecast?.checkedAt || null, updated_at: forecast?.updatedAt || null, source: forecast?.source || FORECAST_URL
  };
  if (!trigger) return { ...shared, timing: "No weather review trigger", signal_level: 0, signal_reason: "No complete forecast interval met the prototype gust or rolling-rain review thresholds." };
  const triggerTime = Date.parse(trigger.at);
  const hoursAhead = Math.max(0, (triggerTime - now) / (60 * 60 * 1000));
  return {
    ...shared,
    available: true, timing: hoursAhead <= FORECAST_SOON_HOURS ? "Within 72 hours" : "Days 4–10",
    signal_level: hoursAhead <= FORECAST_SOON_HOURS ? 2 : 1,
    signal_reason: `${triggers.map((item) => item.reason).join("; ")} · review window ends ${trigger.at}`,
    trigger_at: trigger.at
  };
}

function parseLiveOverride(value, county) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (raw.toLowerCase() === "no_warning") return [];
  const match = raw.match(/^([a-z-]+)\s*[:/]\s*(yellow|orange|red)$/i);
  if (!match) throw new Error(`Invalid live_override for ${county}; use hazard:colour or no_warning`);
  const hazard = HAZARDS.get(match[1].toLowerCase());
  if (!hazard) throw new Error(`Unsupported live_override hazard for ${county}`);
  return [{ id: `REHEARSAL-${county}`, type: match[1], hazard, level: match[2].toLowerCase(), status: "Rehearsal", issued: null, onset: null, expiry: null, counties: [county], rehearsal: true }];
}

const SEASONS = new Set(["winter", "spring", "summer", "autumn"]);

function seasonForTime(value) {
  const month = new Date(value).getUTCMonth() + 1;
  if ([12, 1, 2].includes(month)) return "winter";
  if ([3, 4, 5].includes(month)) return "spring";
  if ([6, 7, 8].includes(month)) return "summer";
  return "autumn";
}

function requestedSeason(value, checkedAt) {
  const season = String(value || "current").trim().toLowerCase();
  if (season === "current") return seasonForTime(checkedAt);
  if (!SEASONS.has(season)) throw new Error("Season must be current, winter, spring, summer or autumn");
  return season;
}

function seasonalMetrics(seasonalRows, county, season) {
  const matches = seasonalRows.filter((row) => canonicalCounty(row.county) === county && normalized(row.season) === season.toLowerCase());
  if (matches.length !== 1) throw new Error(`Expected one ${season} metrics row for ${county}; found ${matches.length}`);
  const row = matches[0];
  const number = (name) => sheetNumber(row[name]);
  const values = {
    fault_events_2021_24: number("fault_events_2021_24"),
    seasonal_meter_years_2021_24: number("seasonal_meter_years_2021_24"),
    fault_rate_per_10000_season_meter_years: number("fault_rate_per_10000_season_meter_years"),
    fault_rate_rank_2021_24: number("fault_rate_rank_2021_24"),
    fault_rate_rank_2021_23_sensitivity: number("fault_rate_rank_2021_23_sensitivity"),
    customer_interruption_instances: number("customer_interruption_instances"),
    instances_per_10000_season_meter_years: number("instances_per_10000_season_meter_years"),
    instances_rank_2021_24: number("instances_rank_2021_24"),
    instances_rank_2021_23_sensitivity: number("instances_rank_2021_23_sensitivity"),
    fault_events_over_72h: number("fault_events_over_72h"),
    over72_rate_per_10000_season_meter_years: number("over72_rate_per_10000_season_meter_years"),
    over72_rank_2021_24: number("over72_rank_2021_24"),
    over72_rank_2021_23_sensitivity: number("over72_rank_2021_23_sensitivity"),
    customer_hours_lost: number("customer_hours_lost"),
    customer_hours_rate_per_10000_season_meter_years: number("customer_hours_rate_per_10000_season_meter_years"),
    customer_hours_rank_2021_24: number("customer_hours_rank_2021_24"),
    customer_hours_rank_2021_23_sensitivity: number("customer_hours_rank_2021_23_sensitivity"),
    priority_mean_rank_2021_24: number("priority_mean_rank_2021_24"),
    priority_rank_2021_24: number("priority_rank_2021_24"),
    priority_mean_rank_2021_23_sensitivity: number("priority_mean_rank_2021_23_sensitivity"),
    priority_rank_2021_23_sensitivity: number("priority_rank_2021_23_sensitivity")
  };
  const componentRanks = [values.fault_rate_rank_2021_24, values.fault_rate_rank_2021_23_sensitivity,
    values.instances_rank_2021_24, values.instances_rank_2021_23_sensitivity,
    values.over72_rank_2021_24, values.over72_rank_2021_23_sensitivity,
    values.customer_hours_rank_2021_24, values.customer_hours_rank_2021_23_sensitivity];
  const priorityRanks = [values.priority_rank_2021_24, values.priority_rank_2021_23_sensitivity];
  if (Object.values(values).some((item) => !Number.isFinite(item)) ||
      componentRanks.some((rank) => rank < 1 || rank > 26) ||
      priorityRanks.some((rank) => !Number.isInteger(rank) || rank < 1 || rank > 26)) {
    throw new Error(`Missing or invalid ${season} metrics for ${county}`);
  }
  return values;
}

function describeHazards(warnings) {
  const order = ["wind", "rain", "thunderstorm", "snow/ice"];
  const items = warnings.map((w) => `${w.hazard} ${w.level}`).sort((a, b) => {
    const ha = a.slice(0, a.lastIndexOf(" ")), hb = b.slice(0, b.lastIndexOf(" "));
    return order.indexOf(ha) - order.indexOf(hb);
  });
  return [...new Set(items)].join(", ");
}

function outreachAction(warnings) {
  const grouped = new Map();
  for (const warning of warnings) {
    if (!grouped.has(warning.hazard)) grouped.set(warning.hazard, new Set());
    grouped.get(warning.hazard).add(warning.level);
  }
  const actions = [];
  for (const hazard of ["wind", "rain", "thunderstorm", "snow/ice"]) {
    const levels = grouped.get(hazard);
    if (!levels) continue;
    const high = levels.has("orange") || levels.has("red");
    if (hazard === "wind") actions.push(high ? "stronger wind preparedness outreach" : "targeted wind preparedness prompt");
    if (hazard === "rain") actions.push(high
      ? (levels.has("red") ? "high-severity official rain warning; elevated rain-preparedness outreach; Red outage evidence is sparse" : "elevated rain-preparedness outreach")
      : "secondary rain preparedness prompt");
    if (hazard === "thunderstorm") actions.push(high
      ? "higher-severity official thunderstorm warning; preparedness outreach; no long-duration claim"
      : "preparedness prompt; no long-duration claim");
    if (hazard === "snow/ice") actions.push(high
      ? "higher-severity official winter warning; winter-readiness advice; lower outage-evidence tier"
      : "lower outage-evidence tier; show official warning and routine advice");
  }
  return actions.join("; ");
}

const ALERT_LABELS = ["Business as usual", "Watch", "Elevated", "High alert"];

function baselineAlertLevel(priorityRank) {
  if (priorityRank <= 7) return 2;
  if (priorityRank <= 19) return 1;
  return 0;
}

function warningAlertLevel(warning) {
  const hazard = warning.hazard;
  const level = String(warning.level || "").toLowerCase();
  if (!SUPPORTED_LEVELS.has(level)) return 0;
  if (hazard === "wind") return level === "yellow" ? 2 : 3;
  if (hazard === "rain") return level === "yellow" ? 1 : level === "orange" ? 2 : 3;
  if (hazard === "thunderstorm" || hazard === "snow/ice") return level === "yellow" ? 1 : level === "orange" ? 2 : 3;
  return 0;
}

function warningEvidenceContext(warning, evidenceRows) {
  const hazard = evidenceHazardKey(warning.hazard);
  const level = String(warning.level || "").toLowerCase();
  const evidence = evidenceRows.find((row) => evidenceHazardKey(row.hazard) === hazard && normalized(row.warning_level) === normalized(warning.level));
  if (!evidence || sheetNumber(evidence.warning_periods_count) === 0) return "no usable archived estimate for this warning colour; category reflects the official severity rule only";
  const count = sheetNumber(evidence.warning_periods_count);
  const starts = sheetNumber(evidence.fault_starts_in_warning_periods);
  const ratio = sheetNumber(evidence.rate_ratio_warning_vs_outside);
  let context = `historical pooled rate ratio ${ratio.toFixed(2)}× (${count} archived warning records; ${starts.toLocaleString()} Fault starts)`;
  if (hazard === "rain" && level === "red") context += "; sparse evidence, interpret cautiously";
  if (hazard === "wind" && level === "red") context += "; smaller sample than Yellow or Orange, no separate multiplier is inferred";
  if (hazard === "thunderstorm" && level === "orange") context += "; smaller sample, and no longer-duration claim is supported";
  if (hazard === "snow/ice") context += "; lower outage-specific evidence tier";
  return context;
}

function readCampaignCapacity(rows) {
  const values = rows.map((row) => String(row.campaign_capacity_slots || "").trim());
  const surgeValues = rows.map((row) => String(row.campaign_surge_slots || "").trim());
  if (values.some((value) => !/^\d+$/.test(value) || Number(value) < 0 || Number(value) > 26)) {
    throw new Error("campaign_capacity_slots must be the same whole number from 0 to 26 on every county row");
  }
  const distinct = [...new Set(values)];
  if (distinct.length !== 1) throw new Error("campaign_capacity_slots must match across all 26 county rows");
  if (surgeValues.some((value) => !/^\d+$/.test(value) || Number(value) < 0 || Number(value) > 26) || new Set(surgeValues).size !== 1) {
    throw new Error("campaign_surge_slots must be the same whole number from 0 to 26 on every county row");
  }
  const overrides = rows.map((row) => String(row.resource_override || "").trim()).filter(Boolean);
  const planned = Number(distinct[0]);
  const reserve = Number(surgeValues[0]);
  if (overrides.length > 1 || (overrides.length === 1 && (!/^\d+$/.test(overrides[0]) || Number(overrides[0]) < 0 || Number(overrides[0]) > planned + reserve))) {
    throw new Error(`Use one blank-or-whole-number resource_override (0–${planned + reserve}) to rehearse total package capacity`);
  }
  const total = overrides.length ? Number(overrides[0]) : planned + reserve;
  return {
    base: planned,
    surge: reserve,
    effective: total,
    effective_baseline: Math.min(planned, total),
    effective_surge: Math.min(reserve, Math.max(0, total - planned)),
    overridden: overrides.length > 0
  };
}

function deterministicDecision(rows, seasonalRows, warnings, checkedAt, question, cacheControl = "not supplied", requested = "current", evidenceRows = []) {
  if (!rows.length) throw new Error("County Sheet contains no data rows");
  const season = requestedSeason(requested, checkedAt);
  const byCounty = new Map();
  for (const row of rows) {
    const county = canonicalCounty(row.county);
    if (!county) throw new Error(`Unrecognized county in Sheet: ${row.county}`);
    if (byCounty.has(county)) throw new Error(`Duplicate county row in Sheet: ${county}`);
    const rate = sheetNumber(row.fault_rate_per_10000_meter_years);
    const rank = sheetNumber(row.historical_rate_rank);
    const metrics = seasonalMetrics(seasonalRows, county, season);
    if (!Number.isFinite(rate) || !Number.isInteger(rank) || !Number.isInteger(sheetNumber(row.historical_rate_rank_2021_23_sensitivity))) throw new Error(`Invalid historical rate/rank for ${county}`);
    const allYearMetrics = {
      all_year_fault_events_2021_24: sheetNumber(row.fault_events_2021_24),
      all_year_customer_interruption_instances: sheetNumber(row.customer_interruption_instances),
      all_year_fault_events_over_72h: sheetNumber(row.fault_events_over_72h)
    };
    byCounty.set(county, { ...row, ...metrics, ...allYearMetrics, county, rate, rank });
  }
  if (byCounty.size !== 26) throw new Error(`Expected 26 county rows; found ${byCounty.size}`);
  const seasonRanks = [...byCounty.values()].map((row) => row.priority_rank_2021_24);
  if (new Set(seasonRanks).size !== 26 || seasonRanks.some((rank) => !Number.isInteger(rank) || rank < 1 || rank > 26)) {
    throw new Error(`Invalid ${season} primary ranks; expected a unique 1–26 ordering`);
  }
  const campaignCapacity = readCampaignCapacity(rows);
  const warningByCounty = new Map();
  for (const warning of warnings) {
    if (!warning.valid || !warning.qualifying) continue;
    for (const county of warning.counties) {
      if (!warningByCounty.has(county)) warningByCounty.set(county, []);
      warningByCounty.get(county).push(warning);
    }
  }
  for (const row of byCounty.values()) {
    const override = parseLiveOverride(row.live_override, row.county);
    if (override !== null) {
      if (override.length) warningByCounty.set(row.county, override);
      else warningByCounty.delete(row.county);
    }
  }
  const countyRows = [...byCounty.values()].map((row) => {
    const countyWarnings = warningByCounty.get(row.county) || [];
    const baselineLevel = baselineAlertLevel(row.priority_rank_2021_24);
    const warningLevels = countyWarnings.map(warningAlertLevel);
    const liveLevel = warningLevels.length ? Math.max(...warningLevels) : 0;
    const alertLevel = Math.max(baselineLevel, liveLevel);
    const alertRationale = countyWarnings.length
      ? `Historical seasonal rank ${row.priority_rank_2021_24} sets baseline ${ALERT_LABELS[baselineLevel]}. ${countyWarnings.map((warning) => `${warning.type} ${warning.level}: ${ALERT_LABELS[warningAlertLevel(warning)]} warning tier; ${warningEvidenceContext(warning, evidenceRows)}.`).join(" ")} Final category is ${ALERT_LABELS[alertLevel]}; warning tiers reinforce or raise the baseline, they are not added together.`
      : `Historical seasonal rank ${row.priority_rank_2021_24} sets ${ALERT_LABELS[baselineLevel]}; no qualifying live county warning is mapped.`;
    return {
      county: row.county, priority_rank: row.priority_rank_2021_24,
      baseline_alert_category: ALERT_LABELS[baselineLevel],
      alert_level: alertLevel,
      alert_category: ALERT_LABELS[alertLevel],
      alert_rationale: alertRationale,
      priority_mean_component_rank: row.priority_mean_rank_2021_24,
      priority_rank_2021_23_sensitivity: row.priority_rank_2021_23_sensitivity,
      priority_mean_component_rank_2021_23_sensitivity: row.priority_mean_rank_2021_23_sensitivity,
      fault_events_2021_24: row.all_year_fault_events_2021_24,
      seasonal_fault_events_2021_24: sheetNumber(row.fault_events_2021_24),
      seasonal_meter_years_2021_24: row.seasonal_meter_years_2021_24,
      customer_interruption_instances: row.all_year_customer_interruption_instances,
      seasonal_customer_interruption_instances: sheetNumber(row.customer_interruption_instances),
      all_year_fault_events_over_72h: row.all_year_fault_events_over_72h,
      fault_rate_per_10000_season_meter_years: row.fault_rate_per_10000_season_meter_years,
      fault_rate_rank_2021_24: row.fault_rate_rank_2021_24,
      fault_rate_rank_2021_23_sensitivity: row.fault_rate_rank_2021_23_sensitivity,
      all_year_fault_rate_per_10000_meter_years: row.rate,
      all_year_fault_rate_rank_2021_24: row.rank,
      all_year_fault_rate_rank_2021_23_sensitivity: sheetNumber(row.historical_rate_rank_2021_23_sensitivity),
      annual_top5_appearances: sheetNumber(row.annual_top5_appearances || 0),
      customer_interruption_instances: sheetNumber(row.customer_interruption_instances),
      instances_per_10000_season_meter_years: row.instances_per_10000_season_meter_years,
      instances_rank_2021_24: row.instances_rank_2021_24,
      instances_rank_2021_23_sensitivity: row.instances_rank_2021_23_sensitivity,
      fault_events_over_72h: sheetNumber(row.fault_events_over_72h),
      over72_rate_per_10000_season_meter_years: row.over72_rate_per_10000_season_meter_years,
      over72_rank_2021_24: row.over72_rank_2021_24,
      over72_rank_2021_23_sensitivity: row.over72_rank_2021_23_sensitivity,
      customer_hours_lost: sheetNumber(row.customer_hours_lost),
      customer_hours_rate_per_10000_season_meter_years: row.customer_hours_rate_per_10000_season_meter_years,
      customer_hours_rank_2021_24: row.customer_hours_rank_2021_24,
      customer_hours_rank_2021_23_sensitivity: row.customer_hours_rank_2021_23_sensitivity,
      current_warning: countyWarnings.length > 0,
      hazard_summary: countyWarnings.length ? describeHazards(countyWarnings) : "No qualifying current warning mapped",
      outreach_action: countyWarnings.length ? outreachAction(countyWarnings) : "Routine seasonal preparedness outreach; no qualifying county warning currently mapped",
      warning_evidence: [], notes: row.notes,
      rehearsal: countyWarnings.some((w) => w.rehearsal)
    };
  }).sort((a, b) => (b.alert_level - a.alert_level) || (a.priority_rank - b.priority_rank) || a.county.localeCompare(b.county));
  const ranked = countyRows.map((row, index) => ({
    ...row,
    outreach_queue_rank: index + 1,
    baseline_campaign_slot: row.priority_rank_2021_24 <= campaignCapacity.effective_baseline ? row.priority_rank_2021_24 : null,
    campaign_slot: null,
    campaign_selected: false,
    campaign_selection_basis: null,
    campaign_surge_slot: null,
    allocation_note: "Seasonal baseline packages are assigned after the forecast refresh."
  }));
  const eligible = ranked.filter((row) => row.current_warning);
  const liveRelevant = warnings.filter((w) => w.valid && w.qualifying);
  const unmapped = liveRelevant.filter((w) => !w.counties.length);
  const summary = liveRelevant.length
    ? `${liveRelevant.length} qualifying Met Eireann warning(s) are active or issued and unexpired. ${eligible.length} county or counties match the Sheet.`
    : (unmapped.length ? "A relevant current warning was found, but its county area could not be matched. The full historical ranking is still shown; check Met Eireann directly for its coverage." : "No qualifying outage-relevant warning is currently issued and unexpired. Show routine 72-hour preparedness advice; the full historical ranking remains available for planning.");
  const warningSummary = `${summary} Checked ${checkedAt}. Feed cache instruction: ${cacheControl}.`;
  const rankingSummary = `${season[0].toUpperCase()}${season.slice(1)} view: historical priority remains the equal-weight mean of four 2021–2024 seasonal metric ranks, with 2021–2023 sensitivity and every component shown. Baseline alert bands use seasonal rank: 1–7 Elevated, 8–19 Watch, and 20–26 Business as usual. Current hazard and warning colour can reinforce or raise each county's category; the highest applicable tier wins, without adding warning ratios. All counties retain routine preparedness information. The prototype plans ${campaignCapacity.effective_baseline} seasonal baseline package(s) and up to ${campaignCapacity.effective_surge} reserve package(s) for emerging conditions${campaignCapacity.overridden ? " (resource override rehearsal active)" : ""}. Warnings tailor baseline packages and can nominate reserve counties; near-term forecast review may nominate remaining reserve packages. Neither displaces a baseline county. The Campaign Manager approves changes; the prototype sends nothing. Historical rank is not a probability.`;
  const inScope = !/\b(my (house|home|address)|which household|probability that i|will i lose power|exact customer|specific home|exact homes?|which .*feeder|feeder.*fail|specific feeder)\b/i.test(question);
  let deterministicSummary;
  if (!inScope) deterministicSummary = "This county-level dataset cannot estimate an individual household's outage probability or identify a specific home. Use official ESB outage information for reported outages.";
  else deterministicSummary = `${rankingSummary} ${eligible.length ? `${eligible.length} county or counties currently have a mapped qualifying warning` : "No qualifying county warning is currently mapped"}${unmapped.length ? "; at least one relevant warning could not be mapped to a county, so check the warning area directly" : ""}. Warnings can change category, shortlist order and message intensity; they do not prove an outage will occur. County rates describe station-attributed historical burden, not household outage probability.`;
  return { ranked_counties: ranked, warning_summary: warningSummary, ranking_summary: rankingSummary,
    deterministic_summary: deterministicSummary, warnings, eligible_counties: eligible, season, in_scope: inScope,
    campaign_capacity: campaignCapacity.effective, campaign_capacity_base: campaignCapacity.base,
    campaign_surge_capacity: campaignCapacity.surge,
    campaign_effective_baseline_capacity: campaignCapacity.effective_baseline,
    campaign_effective_surge_capacity: campaignCapacity.effective_surge,
    campaign_capacity_override_active: campaignCapacity.overridden,
    campaign_selected_counties: ranked.filter((row) => row.campaign_selected),
    used_rehearsal_override: ranked.some((x) => x.rehearsal),
    question, checked_at_utc: checkedAt };
}

async function applyCampaignForecasts(decision, now, env = {}) {
  const withForecasts = await Promise.all(decision.ranked_counties.map(async (row) => {
    try {
      const forecast = await loadForecast(forecastPoint({}, row.county), now, env);
      return { ...row, forecast_timing: summarizeCampaignForecast(forecast, now) };
    } catch (error) {
      return { ...row, forecast_timing: summarizeCampaignForecast({ error: error.message, source: FORECAST_URL }, now) };
    }
  }));
  const ordered = withForecasts.sort((a, b) =>
    (b.alert_level - a.alert_level) ||
    (Number(b.current_warning) - Number(a.current_warning)) ||
    ((b.forecast_timing?.signal_level || 0) - (a.forecast_timing?.signal_level || 0)) ||
    (a.priority_rank - b.priority_rank) || a.county.localeCompare(b.county)
  );
  const baseline = [...withForecasts].sort((a, b) => (a.priority_rank - b.priority_rank) || a.county.localeCompare(b.county));
  const baselineSelected = baseline.slice(0, decision.campaign_effective_baseline_capacity);
  const baselineSlots = new Map(baselineSelected.map((row, index) => [row.county, index + 1]));
  const warned = ordered.filter((row) => row.current_warning && !baselineSlots.has(row.county));
  const forecastOnly = ordered.filter((row) => !row.current_warning && !baselineSlots.has(row.county) && (row.forecast_timing?.signal_level || 0) === 2);
  const surgeCandidates = [];
  const seen = new Set();
  for (const row of [...warned, ...forecastOnly]) if (!seen.has(row.county)) { seen.add(row.county); surgeCandidates.push(row); }
  const surgeSelected = surgeCandidates.slice(0, decision.campaign_effective_surge_capacity);
  const surgeSlots = new Map(surgeSelected.map((row, index) => [row.county, index + 1]));
  const selectedSlots = new Map([...baselineSelected.map((row, index) => [row.county, index + 1]), ...surgeSelected.map((row, index) => [row.county, decision.campaign_effective_baseline_capacity + index + 1])]);
  const candidateQueueRanks = new Map(surgeCandidates.map((row, index) => [row.county, index + 1]));
  decision.ranked_counties = ordered.map((row, index) => {
    const campaignSlot = selectedSlots.get(row.county) || null;
    const isBaseline = baselineSlots.has(row.county);
    const selectionBasis = isBaseline ? (row.current_warning ? "Seasonal baseline · warning-tailored" : "Seasonal baseline") : surgeSlots.has(row.county) ? (row.current_warning ? "Reserve · current official warning" : "Reserve · forecast within 72 hours") : null;
    const outreachAction = row.current_warning
      ? row.outreach_action
      : (row.forecast_timing?.signal_level || 0) > 0
        ? `Lower-priority weather review (${row.forecast_timing.timing}); prepare outreach and recheck official warnings.`
        : row.outreach_action;
    const baselineSlot = baselineSlots.get(row.county) || null;
    const surgeSlot = surgeSlots.get(row.county) || null;
    const allocationNote = baselineSlot
      ? `Seasonal baseline package ${baselineSlot} of ${decision.campaign_effective_baseline_capacity}; it stays in place. ${row.current_warning ? "Tailor its message and timing to the current official warning." : "Refresh the seasonal message as scheduled."} Campaign Manager approval required; nothing is sent.`
      : surgeSlot
        ? `Recommended reserve package ${surgeSlot} of ${decision.campaign_effective_surge_capacity} for ${selectionBasis.toLowerCase()}. It adds to the baseline plan and does not displace another county. Campaign Manager approval required; nothing is sent.`
        : row.current_warning
          ? `Additional warning candidate beyond the ${decision.campaign_effective_surge_capacity} reserve package(s); shown for Campaign Manager overflow decision. No automatic displacement.`
          : (row.forecast_timing?.signal_level || 0) === 1
            ? "Forecast signal is in days 4–10: stage a draft and recheck as it approaches; it does not consume a reserve package yet."
            : "Outside the focused package plan. Routine preparedness information remains available in this county.";
    return { ...row, outreach_queue_rank: candidateQueueRanks.get(row.county) || null, baseline_campaign_slot: baselineSlot, campaign_surge_slot: surgeSlot, campaign_slot: campaignSlot, campaign_selection_basis: campaignSlot ? selectionBasis : null, campaign_selected: Boolean(campaignSlot), outreach_action: outreachAction, allocation_note: allocationNote };
  });
  decision.eligible_counties = decision.ranked_counties.filter((row) => row.current_warning);
  decision.forecast_eligible_counties = decision.ranked_counties.filter((row) => !row.current_warning && (row.forecast_timing?.signal_level || 0) > 0);
  decision.campaign_selected_counties = decision.ranked_counties.filter((row) => row.campaign_selected).sort((a,b) => a.campaign_slot - b.campaign_slot);
  decision.campaign_surge_counties = decision.ranked_counties.filter((row) => row.campaign_surge_slot).sort((a,b) => a.campaign_surge_slot - b.campaign_surge_slot);
  decision.campaign_surge_overflow = surgeCandidates.slice(decision.campaign_effective_surge_capacity).map((row, index) => ({ county: row.county, overflow_rank: index + 1, trigger: row.current_warning ? "Current official warning" : "Forecast weather review within 72 hours", alert_category: row.alert_category, priority_rank: row.priority_rank }));
  decision.campaign_baseline_counties = decision.ranked_counties.filter((row) => row.baseline_campaign_slot).sort((a,b) => a.baseline_campaign_slot - b.baseline_campaign_slot);
  const soon = decision.ranked_counties.filter((row) => row.forecast_timing?.signal_level === 2).length;
  const later = decision.ranked_counties.filter((row) => row.forecast_timing?.signal_level === 1).length;
  const unavailable = decision.ranked_counties.filter((row) => !row.forecast_timing?.available).length;
  const firstForecast = decision.ranked_counties.find((row) => row.forecast_timing?.checked_at_utc)?.forecast_timing;
  decision.forecast_summary = `${soon} county forecast(s) have weather-review flags within 72 hours; ${later} have one in days 4–10; ${unavailable} county forecast(s) unavailable. Forecast review is a lower-priority outreach timing prompt, does not change baseline ranks or alert categories, and is not an outage probability.`;
  decision.forecast_checked_at_utc = firstForecast?.checked_at_utc || null;
  decision.forecast_window_through = decision.ranked_counties.map((row) => row.forecast_timing?.through).filter(Boolean).sort().at(-1) || null;
  decision.forecast_url = FORECAST_URL;
  const triggerPolicy = `Prototype weather-review thresholds: forecast gust at least ${FORECAST_PLANNING_GUST_KMH} km/h, rainfall at least ${FORECAST_PLANNING_RAIN_6H_MM} mm over a complete rolling 6-hour window, or at least ${FORECAST_PLANNING_RAIN_24H_MM} mm over a complete rolling 24-hour window. A forecast flag within 72 hours may nominate a reserve package after current warnings; a days 4–10 signal only stages a draft for recheck. Forecast flags do not change county rank/category and are not official warnings or validated outage-risk thresholds. Longer-range details are less certain and should be rechecked as they update.`;
  decision.ranking_summary += ` Reserve packages are additional to the seasonal baseline, up to ${decision.campaign_effective_surge_capacity} this review. Official-warning counties outside the baseline are considered first, then counties with forecast review within 72 hours; days 4–10 only stage drafts. No baseline package is displaced. Further candidates appear as overflow for the Campaign Manager.`;
  decision.ranking_summary += ` The 10-day county-centroid forecast is a lower-priority timing factor and does not change seasonal ranks or categories. ${triggerPolicy}`;
  const slotList = decision.campaign_selected_counties
    .sort((a,b) => a.campaign_slot - b.campaign_slot)
    .map((row) => `${row.baseline_campaign_slot ? `baseline ${row.baseline_campaign_slot}` : `reserve ${row.campaign_surge_slot}`}: ${row.county} (${row.campaign_selection_basis})`).join("; ");
  if (decision.in_scope) {
    decision.deterministic_summary = `${decision.ranking_summary} ${decision.forecast_summary} Recommended packages for Campaign Manager review: ${slotList || "no package slots (capacity is zero)"}. The seasonal baseline stays in place; reserve packages are additional. All counties retain routine preparedness information. This is a recommendation only; nothing is sent. ${triggerPolicy}`;
  } else {
    decision.deterministic_summary += ` ${decision.forecast_summary} ${triggerPolicy}`;
  }
  return decision;
}

function evidenceHazardKey(value) {
  const key = normalized(value).replace(/\s+/g, " ");
  if (key.startsWith("snow/ice")) return "snow/ice";
  return key;
}

function forecastPlanningNote(forecast) {
  const periods = Array.isArray(forecast?.periods) ? forecast.periods : [];
  if (!periods.length) return null;
  const atMax = (key) => periods.filter((period) => Number.isFinite(Number(period[key])))
    .reduce((best, period) => !best || Number(period[key]) > Number(best[key]) ? period : best, null);
  const atMin = (key) => periods.filter((period) => Number.isFinite(Number(period[key])))
    .reduce((best, period) => !best || Number(period[key]) < Number(best[key]) ? period : best, null);
  const gust = atMax("wind_gust_kmh");
  const precipitation = atMax("precipitation_mm");
  const temperature = atMin("temperature_c");
  const fmt = (value) => Number(value).toFixed(1).replace(/\.0$/, "");
  const when = (period) => String(period?.valid_at || period?.from || "").replace("T", " ").replace(/Z$/, " UTC");
  const summary = [];
  if (gust) summary.push(`highest forecast gust ${fmt(gust.wind_gust_kmh)} km/h at ${when(gust)}`);
  if (precipitation) summary.push(`wettest reported forecast period ${fmt(precipitation.precipitation_mm)} mm at ${when(precipitation)}`);
  if (temperature) summary.push(`lowest forecast temperature ${fmt(temperature.temperature_c)} °C at ${when(temperature)}`);
  if (!summary.length) return null;
  const through = periods.at(-1)?.to || periods.at(-1)?.valid_at;
  return `10-day planning outlook through ${through || "the final returned period"}: ${summary.join("; ")}. Review the forecast timeline and recheck it as it updates. These forecast values are not an issued weather warning or a power-outage prediction.`;
}

function customerAdvice(countyWarnings, forecast) {
  const advice = [
    "Keep phones and power banks charged, and make sure you can find a torch, essential medicines, drinking water and key contact numbers.",
    "Plan for household needs for at least 72 hours using official Be Emergency Ready guidance.",
    "For a reported local outage, check ESB Networks PowerCheck; a weather warning is not confirmation of an outage."
  ];
  const hazards = new Set(countyWarnings.map((warning) => warning.hazard));
  if (hazards.has("wind")) advice.unshift("For the wind warning, secure loose outdoor items and follow Met Eireann updates.");
  if (hazards.has("rain")) advice.unshift("For the rain warning, follow official local safety advice and avoid travelling through floodwater.");
  if (hazards.has("thunderstorm")) advice.unshift("For the thunderstorm warning, stay updated and avoid exposed outdoor areas during lightning.");
  if (hazards.has("snow/ice")) advice.unshift("For the snow or ice warning, plan for travel disruption and keep essential supplies accessible.");
  const forecastNote = forecastPlanningNote(forecast);
  if (forecastNote) advice.unshift(forecastNote);
  return advice;
}

function customerResult(countyRows, seasonalRows, evidenceRows, warnings, checkedAt, forecast, county) {
  const countyRow = countyRows.find((row) => canonicalCounty(row.county) === county);
  if (!countyRow) throw new Error(`No historical county row found for ${county}`);
  const countyWarnings = warnings.filter((warning) => warning.valid && warning.qualifying && warning.counties.includes(county));
  const evidence = countyWarnings.map((warning) => {
    const hazard = evidenceHazardKey(warning.hazard);
    const exact = evidenceRows.find((row) => evidenceHazardKey(row.hazard) === hazard && normalized(row.warning_level) === warning.level);
    const pooled = evidenceRows.find((row) => evidenceHazardKey(row.hazard) === hazard && normalized(row.warning_level) === "any level");
    return { warning, exact: exact || null, pooled: pooled || null };
  });
  const season = seasonForTime(checkedAt);
  const seasonMetrics = seasonalMetrics(seasonalRows, county, season);
  const historical = {
    county,
    fault_events_2021_24: sheetNumber(countyRow.fault_events_2021_24),
    rate_per_10000_meter_years: sheetNumber(countyRow.fault_rate_per_10000_meter_years),
    rank: sheetNumber(countyRow.historical_rate_rank),
    all_year_rank_2021_23_sensitivity: sheetNumber(countyRow.historical_rate_rank_2021_23_sensitivity),
    season,
    seasonal_fault_events_2021_24: seasonMetrics.fault_events_2021_24,
    seasonal_fault_rate_per_10000_meter_years: seasonMetrics.fault_rate_per_10000_season_meter_years,
    seasonal_rank: seasonMetrics.fault_rate_rank_2021_24,
    seasonal_rank_2021_23_sensitivity: seasonMetrics.fault_rate_rank_2021_23_sensitivity,
    seasonal_priority_rank: seasonMetrics.priority_rank_2021_24,
    seasonal_priority_mean_component_rank: seasonMetrics.priority_mean_rank_2021_24,
    seasonal_priority_rank_2021_23_sensitivity: seasonMetrics.priority_rank_2021_23_sensitivity,
    seasonal_instances_rank: seasonMetrics.instances_rank_2021_24,
    seasonal_over72_events: seasonMetrics.fault_events_over_72h,
    seasonal_over72_rank: seasonMetrics.over72_rank_2021_24,
    seasonal_customer_hours_rank: seasonMetrics.customer_hours_rank_2021_24,
    annual_top5_appearances: sheetNumber(countyRow.annual_top5_appearances),
    customer_interruption_instances: sheetNumber(countyRow.customer_interruption_instances),
    events_over_72_hours: sheetNumber(countyRow.fault_events_over_72h),
    note: countyRow.notes
  };
  const warningSummary = countyWarnings.length
    ? `${countyWarnings.length} current Met Eireann warning(s) cover ${county}. Checked ${checkedAt}.`
    : `No supported current Met Eireann wind, rain, thunderstorm or snow/ice warning is mapped to ${county}. This is a feed result at ${checkedAt}, not an assurance that conditions are safe.`;
  return {
    mode: "customer", county, warning_summary: warningSummary,
    historical, warnings: countyWarnings, warning_evidence: evidence,
    forecast, forecast_error: forecast.error || null,
    preparedness_advice: customerAdvice(countyWarnings, forecast),
    checked_at_utc: checkedAt,
    sources: { warning_feed_url: FEED_URL, forecast_url: FORECAST_URL,
      historical_dataset: "ESB Networks FOI01082 Fault events, 2021–2024; CSO MEC07 year-matched electricity meters" }
  };
}

function extractResponseText(data) {
  if (typeof data.output_text === "string") return data.output_text;
  const parts = [];
  for (const item of data.output || []) for (const content of item.content || []) if (content.type === "output_text" && content.text) parts.push(content.text);
  return parts.join("\n").trim();
}

async function aiExplanation(decision, env) {
  if (!decision.in_scope) return { text: decision.deterministic_summary, status: "out_of_scope_guardrail" };
  if (!env.OPENAI_API_KEY) return { text: decision.deterministic_summary, status: "AI explanation not configured; deterministic policy result shown." };
  if (!env.USAGE) return { text: decision.deterministic_summary, status: "AI explanation unavailable: server usage limit is not configured; deterministic result shown." };
  try {
    const counter = env.USAGE.get(env.USAGE.idFromName("ready72"));
    const reservation = await counter.fetch("https://usage.internal/reserve");
    if (reservation.status === 429) return { text: decision.deterministic_summary, status: "READY72's 100-call AI allowance is used; deterministic result shown." };
    if (!reservation.ok) return { text: decision.deterministic_summary, status: "AI explanation unavailable: usage limit could not be checked; deterministic result shown." };
  } catch {
    return { text: decision.deterministic_summary, status: "AI explanation unavailable: usage limit could not be checked; deterministic result shown." };
  }
  const model = env.OPENAI_MODEL || "gpt-6-luna";
  const system = `You explain a READY72 preparedness outreach decision. Never calculate, alter, or reorder rates, alert categories, or campaign slots. Use the separate all_year_county_metrics for whole-period/all-year county counts, rates and all-year rank comparisons; use seasonal fields only for the selected-season campaign order. Do not treat a selected-season count as an all-year count. For questions about whether a county lead is a 2024-only effect, compare the supplied all-year 2021–2024 and 2021–2023 sensitivity ranks and annual top-five appearances, not just the selected-season ranks; the deterministic policy has already assigned all 26 counties. Use only its facts. Respect and mention relevant row-level Sheet notes and constraints when explaining a county. Summarize the selected season, baseline category, live warning category, lower-priority 10-day forecast weather-review flags, and the recommended package counties. The plan is three seasonal baseline packages plus up to two reserve packages. Warnings tailor baseline packages; current warnings outside the baseline are considered first for reserve capacity, then forecast-review signals within 72 hours. Days 4–10 stage drafts only. Baseline assignments are never automatically displaced. If reserve demand exceeds two, show overflow for Campaign Manager decision. One package means a county-tailored preparedness message, local-partner distribution and follow-up review. Operations checks existing activity; the Campaign Manager approves changes. This tool drafts recommendations only; nothing is sent. Forecast thresholds are transparent scenario assumptions: gust at least 75 km/h, complete rolling 6-hour rainfall at least 15 mm, or complete rolling 24-hour rainfall at least 25 mm. A forecast review can affect timing and slot selection after warning and category priorities, but never changes historical rank or alert category; it is not an official warning or validated outage-risk threshold. Explain that warning severity and hazard may reinforce or raise a category, but warning ratios are not multiplied or added. State that historical rates are station-attributed descriptive burden, not household probability. Weather warnings are not outages and overlap is not causation. If asked for individual household risk, exact affected customers, outage cause, grid investment, flooding, or other unsupported content, say the data cannot answer. Keep the answer concise. Mention warning and forecast retrieval time and named sources when relevant.`;
  const payload = {
    model,
    input: [
      { role: "system", content: [{ type: "input_text", text: system }] },
      { role: "user", content: [{ type: "input_text", text: JSON.stringify({
        question: decision.question,
        season: decision.season,
        all_26_ranked_counties: decision.ranked_counties,
        all_year_county_metrics: decision.ranked_counties.map((row) => ({
          county: row.county,
          fault_events_2021_24: row.fault_events_2021_24,
          fault_rate_per_10000_meter_years: row.all_year_fault_rate_per_10000_meter_years,
          fault_rate_rank_2021_24: row.all_year_fault_rate_rank_2021_24,
          fault_rate_rank_2021_23_sensitivity: row.all_year_fault_rate_rank_2021_23_sensitivity,
          annual_top5_appearances: row.annual_top5_appearances
        })),
        currently_warned_counties: decision.eligible_counties,
        campaign_capacity: decision.campaign_capacity,
        campaign_capacity_base: decision.campaign_capacity_base,
        campaign_surge_capacity: decision.campaign_surge_capacity,
        campaign_effective_baseline_capacity: decision.campaign_effective_baseline_capacity,
        campaign_effective_surge_capacity: decision.campaign_effective_surge_capacity,
        campaign_baseline_counties: decision.campaign_baseline_counties,
        campaign_selected_counties: decision.campaign_selected_counties,
        campaign_surge_counties: decision.campaign_surge_counties,
        campaign_surge_overflow: decision.campaign_surge_overflow,
        current_warnings: decision.warnings.filter((w) => w.qualifying),
        deterministic_recommendation: decision.deterministic_summary,
        warning_summary: decision.warning_summary,
        ranking_summary: decision.ranking_summary,
        policy: "Show all 26 counties. Baseline alert category uses the selected season's historical composite rank: 1–7 Elevated, 8–19 Watch, 20–26 Business as usual. A valid county warning may reinforce or raise the category using hazard and official colour; use the highest applicable tier and never add ratios. Wind Yellow is Elevated; Wind Orange/Red High alert. Rain/Thunderstorm/Snow-Ice Yellow is Watch, Orange Elevated, Red High alert; mark sparse or absent historical evidence. A forecast never changes historical rank or alert category. Business plan: three quarterly baseline packages follow seasonal rank and are never displaced automatically. A warning on a baseline county tailors its existing package. Add up to two reserve packages for qualifying warning counties outside baseline first, then qualifying forecast review within 72 hours. Days 4–10 only stage drafts for a later recheck. If reserve candidates exceed capacity, show overflow for Campaign Manager decision. Each package means a county-tailored preparedness message, local-partner distribution and follow-up review. Routine advice stays available in every county. Operations checks live evidence and current campaign activity; the Campaign Manager approves changes. The prototype drafts recommendations only; it sends nothing and keeps no outreach log. Forecast review thresholds are gust >=75 km/h, complete rolling 6-hour rainfall >=15 mm, or complete rolling 24-hour rainfall >=25 mm. These scenario thresholds are not official warning criteria or validated outage-risk thresholds. Category labels are preparedness outreach levels, not outage probability. Keep the original 1–26 seasonal composite rank visible and unchanged."
      }) }] }
    ],
    max_output_tokens: 500,
    reasoning: { effort: "low" },
    store: false
  };
  try {
    const response = await fetch(OPENAI_RESPONSES, {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(18000),
      body: JSON.stringify(payload)
    });
    if (!response.ok) return { text: decision.deterministic_summary, status: `AI explanation unavailable (HTTP ${response.status}); deterministic result shown.` };
    const body = await response.json();
    const result = extractResponseText(body);
    const usage = body.usage ? {
      input_tokens: Number(body.usage.input_tokens) || 0,
      output_tokens: Number(body.usage.output_tokens) || 0
    } : null;
    return result ? { text: result, status: "ok", model, usage } : { text: decision.deterministic_summary, status: "AI returned no explanation; deterministic result shown." };
  } catch (error) {
    return { text: decision.deterministic_summary, status: `AI explanation unavailable; deterministic result shown (${error.message}).` };
  }
}

async function customerAiExplanation(customer, question, env) {
  const fallback = customer.preparedness_advice.join(" ");
  if (/\b(which exact homes?|specific home|which household|which .*feeder|feeder.*fail|specific feeder|exact customer)\b/i.test(question)) {
    return { text: `I can’t identify exact homes or predict which ESB feeder will fail. The county-level history and weather sources do not support household- or feeder-level outage predictions. Use ESB Networks PowerCheck for reported outages.`, status: "out_of_scope_guardrail" };
  }
  if (!env.OPENAI_API_KEY) return { text: fallback, status: "AI explanation not configured; deterministic area guidance shown." };
  if (!env.USAGE) return { text: fallback, status: "AI explanation unavailable: server usage limit is not configured; deterministic area guidance shown." };
  try {
    const counter = env.USAGE.get(env.USAGE.idFromName("ready72"));
    const reservation = await counter.fetch("https://usage.internal/reserve");
    if (reservation.status === 429) return { text: fallback, status: "READY72's 100-call AI allowance is used; deterministic area guidance shown." };
    if (!reservation.ok) return { text: fallback, status: "AI explanation unavailable: usage limit could not be checked; deterministic area guidance shown." };
  } catch {
    return { text: fallback, status: "AI explanation unavailable: usage limit could not be checked; deterministic area guidance shown." };
  }
  const forecastPeriods = (customer.forecast?.periods || []).map((period) => ({
    valid_at: period.valid_at, from: period.from, to: period.to,
    temperature_c: period.temperature_c, wind_gust_kmh: period.wind_gust_kmh,
    precipitation_mm: period.precipitation_mm, conditions: period.conditions
  }));
  const evidence = customer.warning_evidence.map((item) => ({
    hazard: item.warning.hazard, warning_type: item.warning.type, warning_level: item.warning.level,
    archived_colour_specific_comparison: item.exact, archived_any_level_comparison: item.pooled
  }));
  const system = `You are READY72's area-preparedness explainer. Answer only from the supplied county-level context, in plain language and briefly. Do not calculate new metrics, change any stored ranks or infer the chance that this county, a household, or an individual will lose power. A Met Eireann warning is not an outage report; a forecast is not an issued warning and must not be used to upgrade the campaign alert category. Historical warning rate ratios describe pooled past associations, not causal effects or local forecasts. Treat customer-interruption instances as repeated recorded instances, not unique households. The 72-hour target is household preparedness guidance, not a claim about typical outage duration. Mention the relevant source and retrieval time when using current data. If a live feed failed or the supplied evidence does not answer the question, say so and direct the user to the official source.`;
  const payload = {
    model: env.OPENAI_MODEL || "gpt-6-luna",
    input: [
      { role: "system", content: [{ type: "input_text", text: system }] },
      { role: "user", content: [{ type: "input_text", text: JSON.stringify({
        question, county: customer.county, checked_at_utc: customer.checked_at_utc,
        historical: customer.historical, current_warning_summary: customer.warning_summary,
        current_warnings: customer.warnings, historical_warning_evidence: evidence,
        forecast_source: customer.sources.forecast_url,
        forecast_retrieved_at: customer.forecast?.checkedAt || null,
        forecast_location_basis: customer.forecast?.location_basis || null,
        forecast_error: customer.forecast_error,
        forecast_periods: forecastPeriods,
        deterministic_preparedness_advice: customer.preparedness_advice,
        sources: customer.sources
      }) }] }
    ],
    max_output_tokens: 450,
    reasoning: { effort: "low" },
    store: false
  };
  try {
    const response = await fetch(OPENAI_RESPONSES, {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(18000),
      body: JSON.stringify(payload)
    });
    if (!response.ok) return { text: fallback, status: `AI explanation unavailable (HTTP ${response.status}); deterministic area guidance shown.` };
    const body = await response.json();
    const result = extractResponseText(body);
    const usage = body.usage ? {
      input_tokens: Number(body.usage.input_tokens) || 0,
      output_tokens: Number(body.usage.output_tokens) || 0
    } : null;
    return result ? { text: result, status: "ok", model: payload.model, usage } : { text: fallback, status: "AI returned no explanation; deterministic area guidance shown." };
  } catch (error) {
    return { text: fallback, status: `AI explanation unavailable; deterministic area guidance shown (${error.message}).` };
  }
}

function corsHeaders(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = String(env.ALLOWED_ORIGIN || "").trim();
  const headers = { "Vary": "Origin", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Content-Type": "application/json; charset=utf-8" };
  if (allowed && origin === allowed) headers["Access-Control-Allow-Origin"] = allowed;
  if (!allowed && origin === "http://localhost:8788") headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function jsonResponse(request, env, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(request, env) });
}

export async function handleRequest(request, env = {}) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  if (url.pathname === "/health" && request.method === "GET") return jsonResponse(request, env, { ok: true, service: "READY72 decision support" });
  if (!["/answer", "/customer"].includes(url.pathname) || request.method !== "POST") return jsonResponse(request, env, { error: "Not found" }, 404);
  let body;
  try { body = await request.json(); } catch { return jsonResponse(request, env, { error: "Request body must be valid JSON" }, 400); }
  const isCustomer = url.pathname === "/customer";
  const question = String(body.question || "").trim();
  const county = canonicalCounty(body.county || "");
  if (isCustomer && !county) return jsonResponse(request, env, { error: "Choose one of the 26 counties" }, 400);
  if (isCustomer && question.length > 500) return jsonResponse(request, env, { error: "Question must contain at most 500 characters" }, 400);
  if (!isCustomer && (!question || question.length > 500)) return jsonResponse(request, env, { error: "Question must contain 1–500 characters" }, 400);
  for (const name of ["SHEET_CSV_URL", "SEASONAL_CSV_URL", "WARNING_EVIDENCE_CSV_URL"]) {
    const value = env[name];
    if (!value) continue;
    try { new URL(value); } catch { return jsonResponse(request, env, { error: `${name} is invalid` }, 500); }
    if (!/^https:/.test(value)) return jsonResponse(request, env, { error: `${name} must use HTTPS` }, 500);
  }
  try {
    const now = Number(env.TEST_NOW_MS) || Date.now();
    const getCsvText = async (testName, urlName, optional = false) => {
      if (env[testName] !== undefined) return String(env[testName]);
      if (!env[urlName]) {
        if (optional) return "";
        throw new Error(`${urlName} is not configured`);
      }
      const response = await fetch(env[urlName], { headers: { "Accept": "text/csv,text/plain" }, cf: { cacheTtl: 0, cacheEverything: false } });
      if (!response.ok) throw new Error(`${urlName} returned HTTP ${response.status}`);
      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (!/(csv|text|octet-stream)/.test(contentType)) throw new Error(`${urlName} did not return CSV/text content`);
      return response.text();
    };
    const [countyText, seasonalText, evidenceText, live] = await Promise.all([
      getCsvText("TEST_SHEET_CSV", "SHEET_CSV_URL"),
      getCsvText("TEST_SEASONAL_CSV", "SEASONAL_CSV_URL"),
      getCsvText("TEST_WARNING_EVIDENCE_CSV", "WARNING_EVIDENCE_CSV_URL", true),
      env.TEST_WARNING_FEED !== undefined
        ? Promise.resolve({ warnings: env.TEST_WARNING_FEED, checkedAt: new Date(now).toISOString(), cacheControl: "test fixture", lastModified: null })
        : loadWarnings(now, env)
    ]);
    const rows = parseCsv(countyText);
    const seasonalRows = parseSeasonalCsv(seasonalText);
    const evidenceRows = evidenceText ? parseWarningEvidence(evidenceText) : [];
    if (rows.length !== 26) throw new Error(`Expected 26 county Sheet rows; found ${rows.length}`);
    if (seasonalRows.length !== 104) throw new Error(`Expected 104 county-season rows; found ${seasonalRows.length}`);
    if (isCustomer) {
      let forecast;
      try {
        forecast = await loadForecast(forecastPoint(body, county), now, env);
      } catch (error) {
        forecast = { error: error.message, source: FORECAST_URL };
      }
      const customer = customerResult(rows, seasonalRows, evidenceRows, live.warnings, live.checkedAt, forecast, county);
      if (question) {
        const ai = await customerAiExplanation(customer, question, env);
        customer.answer = ai.text;
        customer.ai_status = ai.status;
        customer.model = ai.model || null;
        customer.ai_usage = ai.usage || null;
      }
      return jsonResponse(request, env, customer);
    }
    const decision = deterministicDecision(rows, seasonalRows, live.warnings, live.checkedAt, question, live.cacheControl, body.season || "current", evidenceRows);
    const evidenceByCounty = new Map();
    for (const warning of live.warnings.filter((item) => item.valid && item.qualifying)) {
      for (const warningCounty of warning.counties) {
        const hazard = evidenceHazardKey(warning.hazard);
        const exact = evidenceRows.find((row) => evidenceHazardKey(row.hazard) === hazard && normalized(row.warning_level) === warning.level);
        const pooled = evidenceRows.find((row) => evidenceHazardKey(row.hazard) === hazard && normalized(row.warning_level) === "any level");
        if (!evidenceByCounty.has(warningCounty)) evidenceByCounty.set(warningCounty, []);
        evidenceByCounty.get(warningCounty).push({ type: warning.type, level: warning.level, exact, pooled });
      }
    }
    decision.ranked_counties = decision.ranked_counties.map((row) => ({ ...row, warning_evidence: evidenceByCounty.get(row.county) || [] }));
    decision.eligible_counties = decision.ranked_counties.filter((row) => row.current_warning);
    await applyCampaignForecasts(decision, now, env);
    const ai = await aiExplanation(decision, env);
    const publicWarnings = decision.warnings.map((w) => ({ id: w.id, type: w.type, level: w.level, status: w.status, issued: w.issued, onset: w.onset, expiry: w.expiry, headline: w.headline, description: w.description, counties: w.counties, valid: w.valid, qualifying: w.qualifying, area_descriptions: w.area_descriptions, rehearsal: Boolean(w.rehearsal) }));
    return jsonResponse(request, env, {
      answer: ai.text, deterministic_summary: decision.deterministic_summary,
      ai_status: ai.status, model: ai.model || null, ai_usage: ai.usage || null,
      warning_summary: decision.warning_summary, ranking_summary: decision.ranking_summary,
      ranked_counties: decision.ranked_counties, eligible_counties: decision.eligible_counties,
      campaign_capacity: decision.campaign_capacity, campaign_capacity_base: decision.campaign_capacity_base,
      campaign_surge_capacity: decision.campaign_surge_capacity,
      campaign_effective_baseline_capacity: decision.campaign_effective_baseline_capacity,
      campaign_effective_surge_capacity: decision.campaign_effective_surge_capacity,
      campaign_capacity_override_active: decision.campaign_capacity_override_active,
      campaign_selected_counties: decision.campaign_selected_counties,
      campaign_baseline_counties: decision.campaign_baseline_counties,
      campaign_surge_counties: decision.campaign_surge_counties,
      campaign_surge_overflow: decision.campaign_surge_overflow,
      forecast_eligible_counties: decision.forecast_eligible_counties,
      forecast_summary: decision.forecast_summary,
      season: decision.season,
      in_scope: decision.in_scope,
      warnings: publicWarnings,
      sources: { checked_at_utc: live.checkedAt, warning_feed_url: FEED_URL, warning_cache_control: live.cacheControl, warning_last_modified: live.lastModified,
        forecast_url: decision.forecast_url, forecast_checked_at_utc: decision.forecast_checked_at_utc, forecast_window_through: decision.forecast_window_through,
        historical_dataset: "ESB Networks FOI01082 Fault events, 2021–2024; CSO MEC07 year-matched electricity meters", historical_summary: "Published READY72 26-county Sheet" }
    });
  } catch (error) {
    return jsonResponse(request, env, { error: `Current recommendation unavailable: ${error.message}`, safe_fallback: "Check Met Eireann directly and use routine preparedness guidance; do not infer there is no warning." }, 503);
  }
}

export default { fetch: handleRequest };

