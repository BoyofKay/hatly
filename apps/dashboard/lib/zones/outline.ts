/**
 * Owner request 2026-12-06 (zones map): plain geometry for drawn zone outlines. Points are [latitude, longitude]; at town scale a
 * flat plane is accurate enough for "is this point inside" and "do these two shapes overlap" (guidance only, never pricing).
 */
export type LatLng = [number, number];

/** Ray casting: is the point strictly inside the polygon (edges count as inside)? */
export function pointInPolygon(p: LatLng, poly: LatLng[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i];
    const [yj, xj] = poly[j];
    if (onSegment(p, poly[j], poly[i])) return true;
    if ((yi > p[0]) !== (yj > p[0]) && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function cross(o: LatLng, a: LatLng, b: LatLng): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function onSegment(p: LatLng, a: LatLng, b: LatLng): boolean {
  return Math.abs(cross(a, b, p)) < 1e-12 && Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
}

/** Do the two segments properly cross (touching at an end point does not count — shared borders are fine)? */
export function segmentsCross(a1: LatLng, a2: LatLng, b1: LatLng, b2: LatLng): boolean {
  const d1 = cross(b1, b2, a1);
  const d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1);
  const d4 = cross(a1, a2, b2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

const edges = (poly: LatLng[]): Array<[LatLng, LatLng]> => poly.map((p, i) => [p, poly[(i + 1) % poly.length]]);

/** Two zone shapes overlap when their borders cross, or one lies inside the other. Sharing a border is not an overlap. */
export function polygonsOverlap(a: LatLng[], b: LatLng[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  for (const [p1, p2] of edges(a)) for (const [q1, q2] of edges(b)) if (segmentsCross(p1, p2, q1, q2)) return true;
  const strictlyInside = (p: LatLng, poly: LatLng[]) => pointInPolygon(p, poly) && !edges(poly).some(([x, y]) => onSegment(p, x, y));
  // Corners and edge midpoints: also catches identical shapes, or one whose corners all sit on the other's border.
  const probes = (poly: LatLng[]): LatLng[] => [...poly, ...edges(poly).map(([x, y]): LatLng => [(x[0] + y[0]) / 2, (x[1] + y[1]) / 2])];
  if (probes(a).some((p) => strictlyInside(p, b)) || probes(b).some((p) => strictlyInside(p, a))) return true;
  const same = (x: LatLng[], y: LatLng[]) => x.length === y.length && x.every((p) => y.some((q) => q[0] === p[0] && q[1] === p[1]));
  return same(a, b);
}

/** The outline's own border crosses itself (a "bow tie") — usually a corner dragged to the wrong place. */
export function selfCrosses(poly: LatLng[]): boolean {
  const e = edges(poly);
  for (let i = 0; i < e.length; i++) {
    for (let j = i + 1; j < e.length; j++) {
      if (j === i + 1 || (i === 0 && j === e.length - 1)) continue; // neighbours share a corner
      if (segmentsCross(e[i][0], e[i][1], e[j][0], e[j][1])) return true;
    }
  }
  return false;
}

/** A simple centre for the zone's name label: the average of its corners. */
export function labelPoint(poly: LatLng[]): LatLng {
  const n = poly.length || 1;
  return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
}

/** Rounds to 6 decimals (about 10 cm), like the server. */
export const round6 = (p: LatLng): LatLng => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
