import { cellToLatLng, gridDisk, isValidCell, latLngToCell } from 'h3-js';
import {
  CORIDE_H3_INSTANT_RING_K,
  CORIDE_H3_RESOLUTION,
  type LatLngPoint,
} from '../types';
import { haversineMeters } from './route-geometry';

/** Hard safety ceilings preventing memory/GIN bloat on long inter-city corridors (G3-C). */
export const CORIDE_MAX_CORRIDOR_H3_CELLS = 2500;
export const CORIDE_MAX_ROUTE_VERTICES = 4000;
const ENDPOINT_OVERSHOOT_TOLERANCE_METERS = 80;

export function isValidGeoCoordinate(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Computes an official h3-js Resolution 9 cell index for Co-Ride Sync spatial indexing (CR-CORIDE-05).
 */
export function computeCorideH3Cell(lat: number, lng: number): string {
  if (!isValidGeoCoordinate(lat, lng)) {
    throw new RangeError(`Invalid coordinates for H3 cell: (${lat}, ${lng})`);
  }
  return latLngToCell(lat, lng, CORIDE_H3_RESOLUTION);
}

/**
 * Returns the coarse H3 Resolution 9 cell centroid (~150m anonymity radius) so exact doorstep
 * pickup/dropoff GPS coordinates are NEVER exposed pre-commit (G4-A).
 */
export function getCoarsePreCommitPointFromH3(h3Cell: string): LatLngPoint {
  if (!isValidCell(h3Cell)) {
    throw new RangeError(`Invalid H3 cell index: ${h3Cell}`);
  }
  const [lat, lng] = cellToLatLng(h3Cell);
  return { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };
}

/**
 * Returns rings A (center, k=0) and B (k=1 neighbors, ~348m average radius) at Resolution 9.
 * Ring C (k=2) is intentionally excluded for instant scan per CORIDE-DECISIVE-REF-V1.0.
 */
export function getCorideInstantSearchCells(originH3: string): string[] {
  if (!isValidCell(originH3)) {
    throw new RangeError(`Invalid H3 cell index: ${originH3}`);
  }
  return gridDisk(originH3, CORIDE_H3_INSTANT_RING_K);
}

/**
 * Fast spatial pre-filter verifying whether a candidate H3 cell falls inside
 * the Resolution 9 k=1 instant scan disk around a reference point.
 */
export function isCellWithinCorideInstantDisk(referenceH3: string, candidateH3: string): boolean {
  if (!isValidCell(referenceH3) || !isValidCell(candidateH3)) {
    return false;
  }
  return getCorideInstantSearchCells(referenceH3).includes(candidateH3);
}

export function isValidCorideH3Cell(cell: string): boolean {
  return typeof cell === 'string' && cell.length > 0 && isValidCell(cell);
}

function signedAlongMeters(anchor: LatLngPoint, forwardTarget: LatLngPoint, testPoint: LatLngPoint): number {
  const rad = (anchor.lat * Math.PI) / 180;
  const mLat = 111_132.954;
  const mLng = 111_319.49 * Math.cos(rad);
  const fx = (forwardTarget.lng - anchor.lng) * mLng;
  const fy = (forwardTarget.lat - anchor.lat) * mLat;
  const fLen = Math.hypot(fx, fy);
  if (fLen <= 1) return 0;
  const px = (testPoint.lng - anchor.lng) * mLng;
  const py = (testPoint.lat - anchor.lat) * mLat;
  return (px * fx + py * fy) / fLen;
}

/**
 * Builds a bounded, gap-free H3 Resolution 9 corridor cell set (centerline + left/right k=1)
 * with endpoint overshoot trimming (G3-A) and cardinality ceiling protection (G3-C).
 */
export function buildCorridorH3Cells(
  routePoints: readonly LatLngPoint[],
  stepMeters = 200,
): string[] {
  if (routePoints.length === 0) {
    throw new RangeError('routePoints must contain at least one coordinate');
  }
  if (routePoints.length > CORIDE_MAX_ROUTE_VERTICES) {
    throw new RangeError(`routePoints exceeds maximum allowed vertices (${CORIDE_MAX_ROUTE_VERTICES})`);
  }
  for (const pt of routePoints) {
    if (!isValidGeoCoordinate(pt.lat, pt.lng)) {
      throw new RangeError(`Invalid coordinates for H3 cell: (${pt.lat}, ${pt.lng})`);
    }
  }

  let totalMeters = 0;
  for (let i = 0; i < routePoints.length - 1; i += 1) {
    totalMeters += haversineMeters(routePoints[i], routePoints[i + 1]);
  }
  const baseStep = Math.max(50, Number.isFinite(stepMeters) ? stepMeters : 200);
  // Adapt interpolation step for ultra-long inter-city corridors so GIN array stays within CORIDE_MAX_CORRIDOR_H3_CELLS
  const minAdaptiveStep = totalMeters > 0 ? Math.ceil((totalMeters * 5) / CORIDE_MAX_CORRIDOR_H3_CELLS) : baseStep;
  const safeStep = Math.max(baseStep, minAdaptiveStep);

  const originPt = routePoints[0];
  const destPt = routePoints[routePoints.length - 1];
  const firstForward = routePoints.find((p, idx) => idx > 0 && haversineMeters(originPt, p) >= 1) ?? null;
  const lastBackward = [...routePoints].reverse().find((p, idx) => idx > 0 && haversineMeters(destPt, p) >= 1) ?? null;
  const originH3 = computeCorideH3Cell(originPt.lat, originPt.lng);
  const destH3 = computeCorideH3Cell(destPt.lat, destPt.lng);

  const cells = new Set<string>([originH3, destH3]);

  const addDisk = (lat: number, lng: number, trimAtStart: boolean, trimAtEnd: boolean) => {
    const center = computeCorideH3Cell(lat, lng);
    const checkStart = (trimAtStart || center === originH3) && firstForward !== null;
    const checkEnd = (trimAtEnd || center === destH3) && lastBackward !== null;
    if (cells.size < CORIDE_MAX_CORRIDOR_H3_CELLS) cells.add(center);
    for (const diskCell of getCorideInstantSearchCells(center)) {
      if (cells.size >= CORIDE_MAX_CORRIDOR_H3_CELLS) return;
      if (diskCell === center || diskCell === originH3 || diskCell === destH3) {
        cells.add(diskCell);
        continue;
      }
      if (checkStart || checkEnd) {
        const [cLat, cLng] = cellToLatLng(diskCell);
        const centroid: LatLngPoint = { lat: cLat, lng: cLng };
        if (checkStart && firstForward && signedAlongMeters(originPt, firstForward, centroid) < -ENDPOINT_OVERSHOOT_TOLERANCE_METERS) {
          continue;
        }
        if (checkEnd && lastBackward && signedAlongMeters(destPt, lastBackward, centroid) < -ENDPOINT_OVERSHOOT_TOLERANCE_METERS) {
          continue;
        }
      }
      cells.add(diskCell);
    }
  };

  for (let i = 0; i < routePoints.length; i += 1) {
    const current = routePoints[i];
    addDisk(current.lat, current.lng, i === 0, i === routePoints.length - 1);

    if (i < routePoints.length - 1) {
      const next = routePoints[i + 1];
      const segMeters = haversineMeters(current, next);
      const steps = Math.max(1, Math.ceil(segMeters / safeStep));
      for (let s = 1; s < steps; s += 1) {
        if (cells.size >= CORIDE_MAX_CORRIDOR_H3_CELLS) break;
        const t = s / steps;
        addDisk(
          current.lat + (next.lat - current.lat) * t,
          current.lng + (next.lng - current.lng) * t,
          false,
          false,
        );
      }
    }
  }
  return [...cells];
}

/**
 * O(1) H3 corridor membership check using a pre-built Set (hoisted outside candidate loops — G3-B).
 */
export function isCandidateWithinCorridorH3Set(
  corridorCellSet: ReadonlySet<string>,
  pickupH3: string,
  dropoffH3: string,
): boolean {
  if (!isValidCorideH3Cell(pickupH3) || !isValidCorideH3Cell(dropoffH3)) {
    return false;
  }
  return corridorCellSet.has(pickupH3) && corridorCellSet.has(dropoffH3);
}

/**
 * Mirrors PostgreSQL `corridor_h3_cells @> ARRAY[pickup_h3, dropoff_h3]` pre-filter.
 */
export function isCandidateWithinCorridorH3(
  corridorH3Cells: readonly string[],
  pickupH3: string,
  dropoffH3: string,
): boolean {
  if (!isValidCorideH3Cell(pickupH3) || !isValidCorideH3Cell(dropoffH3)) {
    return false;
  }
  return isCandidateWithinCorridorH3Set(new Set(corridorH3Cells), pickupH3, dropoffH3);
}
