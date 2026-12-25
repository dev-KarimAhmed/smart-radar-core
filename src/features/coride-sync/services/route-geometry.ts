import type { LatLngPoint } from '../types';

const EARTH_RADIUS_METERS = 6_371_000;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in meters between two geographic points.
 */
export function haversineMeters(a: LatLngPoint, b: LatLngPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Smallest angular difference in degrees [0, 180] between two compass headings.
 */
export function angularHeadingDeltaDegrees(headingA: number, headingB: number): number {
  const normA = ((headingA % 360) + 360) % 360;
  const normB = ((headingB % 360) + 360) % 360;
  const raw = Math.abs(normA - normB);
  return raw > 180 ? 360 - raw : raw;
}

/**
 * Forward compass bearing in degrees [0, 360) from geographic point `a` to point `b`.
 */
export function computeSegmentBearingDegrees(a: LatLngPoint, b: LatLngPoint): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return Number((((deg % 360) + 360) % 360).toFixed(2));
}

export interface CorridorProjection {
  /** Shortest perpendicular distance in meters from the point to the polyline corridor. */
  distanceMeters: number;
  /** Normalized progress ratio along the master corridor [0.0 = origin, 1.0 = destination]. */
  progressRatio: number;
  /** Local forward compass bearing [0, 360) of the matched corridor segment at the projection point. */
  segmentBearingDegrees: number;
}

export interface CorridorProjectionIndex {
  readonly corridorPoints: readonly LatLngPoint[];
  readonly segmentLengths: readonly number[];
  readonly totalLength: number;
}

/**
 * Precomputes corridor segment lengths and total length once so multiple projections
 * (e.g., pickup + dropoff) avoid recomputing Haversine distances across every vertex (G5-A).
 */
export function buildCorridorProjectionIndex(
  corridorPoints: readonly LatLngPoint[],
): CorridorProjectionIndex {
  if (corridorPoints.length < 2) {
    throw new RangeError('corridorPoints must contain at least 2 points');
  }
  let totalLength = 0;
  const segmentLengths: number[] = new Array(corridorPoints.length - 1);
  for (let i = 0; i < corridorPoints.length - 1; i += 1) {
    const len = haversineMeters(corridorPoints[i], corridorPoints[i + 1]);
    segmentLengths[i] = len;
    totalLength += len;
  }
  return { corridorPoints, segmentLengths, totalLength };
}

/**
 * Projects a candidate pickup/dropoff point onto a pre-indexed corridor without recomputing segment lengths.
 */
export function projectPointOntoIndexedCorridor(
  point: LatLngPoint,
  index: CorridorProjectionIndex,
): CorridorProjection {
  const { corridorPoints, segmentLengths, totalLength } = index;
  if (totalLength <= 0) {
    return {
      distanceMeters: haversineMeters(point, corridorPoints[0]),
      progressRatio: 0,
      segmentBearingDegrees: 0,
    };
  }

  const refLatRad = toRad(point.lat);
  const metersPerDegLat = 111_132.954;
  const metersPerDegLng = 111_319.49 * Math.cos(refLatRad);

  let bestDistance = Number.POSITIVE_INFINITY;
  let bestCumulative = 0;
  let bestSegmentIndex = -1;
  let cumulativeBefore = 0;

  for (let i = 0; i < corridorPoints.length - 1; i += 1) {
    const segLen = segmentLengths[i];
    const a = corridorPoints[i];
    const b = corridorPoints[i + 1];
    const ax = (a.lng - point.lng) * metersPerDegLng;
    const ay = (a.lat - point.lat) * metersPerDegLat;
    const bx = (b.lng - point.lng) * metersPerDegLng;
    const by = (b.lat - point.lat) * metersPerDegLat;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 0 || segLen <= 0) {
      cumulativeBefore += segLen;
      continue;
    }

    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
    const closestX = ax + t * dx;
    const closestY = ay + t * dy;
    const dist = Math.hypot(closestX, closestY);

    if (dist < bestDistance) {
      bestDistance = dist;
      bestCumulative = cumulativeBefore + t * segLen;
      bestSegmentIndex = i;
    }
    cumulativeBefore += segLen;
  }

  if (bestSegmentIndex < 0) {
    return {
      distanceMeters: Math.round(haversineMeters(point, corridorPoints[0])),
      progressRatio: 0,
      segmentBearingDegrees: 0,
    };
  }

  return {
    distanceMeters: Math.round(bestDistance),
    progressRatio: Number((bestCumulative / totalLength).toFixed(4)),
    segmentBearingDegrees: computeSegmentBearingDegrees(
      corridorPoints[bestSegmentIndex],
      corridorPoints[bestSegmentIndex + 1],
    ),
  };
}

/**
 * Projects a candidate pickup/dropoff point onto an ordered master route polyline
 * using local equirectangular tangent-plane projection (accurate to < 0.2% over urban corridors).
 */
export function projectPointOntoCorridor(
  point: LatLngPoint,
  corridorPoints: readonly LatLngPoint[],
): CorridorProjection {
  return projectPointOntoIndexedCorridor(point, buildCorridorProjectionIndex(corridorPoints));
}

/**
 * Deterministic browser-safe FNV-1a 64-bit route fingerprint computed once on trip creation (G5-B)
 * to identify extracted geometry and prevent redundant recalculations.
 */
export function computeRouteGeometrySignature(params: {
  originLat: number;
  originLng: number;
  destinationLat: number;
  destinationLng: number;
  polyline: string;
  corridorPoints?: readonly LatLngPoint[];
}): string {
  const pts = params.corridorPoints ?? [];
  const sample = pts.length > 0
    ? `${pts.length}:${pts[0].lat.toFixed(5)},${pts[0].lng.toFixed(5)}:${pts[pts.length - 1].lat.toFixed(5)},${pts[pts.length - 1].lng.toFixed(5)}`
    : '0';
  const payload = [
    params.originLat.toFixed(5),
    params.originLng.toFixed(5),
    params.destinationLat.toFixed(5),
    params.destinationLng.toFixed(5),
    params.polyline.trim(),
    sample,
  ].join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i += 1) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `rsig_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Decodes an OSRM/Google encoded polyline string into geographic vertices (precision 5 default).
 * Fail-Closed: stops cleanly on malformed bytes or excessive vertex count.
 */
export function decodePolylineToPoints(encoded: string, precision = 5, maxPoints = 4000): LatLngPoint[] {
  if (typeof encoded !== 'string' || !encoded.length) return [];
  const factor = 10 ** precision;
  const points: LatLngPoint[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length && points.length < maxPoints) {
    let result = 0;
    let shift = 0;
    let byte = 0;
    do {
      if (index >= encoded.length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0) return [];
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && shift < 35);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);

    result = 0;
    shift = 0;
    do {
      if (index >= encoded.length) return points;
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0) return [];
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && shift < 35);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);

    const decodedLat = lat / factor;
    const decodedLng = lng / factor;
    if (decodedLat < -90 || decodedLat > 90 || decodedLng < -180 || decodedLng > 180) return [];
    points.push({ lat: decodedLat, lng: decodedLng });
  }
  return points;
}

/**
 * Computes the road-network bearing from the first non-degenerate segment (>= 1m) of a decoded polyline.
 */
export function computeRoadGeometryInitialBearing(points: readonly LatLngPoint[]): number | null {
  for (let i = 0; i < points.length - 1; i += 1) {
    if (haversineMeters(points[i], points[i + 1]) >= 1) {
      return computeSegmentBearingDegrees(points[i], points[i + 1]);
    }
  }
  return null;
}
