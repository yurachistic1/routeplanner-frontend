// What a route carries besides its line: its heights (the chart and the
// climb, js/profile.js) and what the ground is like (js/surface.js). Loops
// and A to B's legs come with both; any other route shown (GPS art, a
// favourite or shared link kept before they were, a route opened in Edit)
// has whatever it lacks looked up along its line, once, and a favourite
// keeps what's found (2026-12-03, the user: the same everywhere, rather
// than rules that differ from mode to mode). GPS art doesn't show them,
// but they go with its routes into favourites, Edit, GPX files and links.

import { LEGS_BASE } from "./api.js";
import { encodeLine } from "./polyline.js";
import { climbOf, hasProfile, shrinkProfile, smoothHeights } from "./profile.js";
import { surfaceAlong } from "./surface.js";

const HEIGHTS_WAIT_MS = 20000; // a 1,000 km line takes a few seconds
const ASKED_KEEP = 30;

// The backend's heights along line ([lon, lat]), POST /heights:
// { elevation, elevationStep }, evenly spaced over it (5 m apart up to
// 100 km), or null: none known there (off the map), or no answer within
// wait ms. The same line isn't asked about twice while the page is open,
// unless there was no answer.
const asked = new Map(); // encoded line -> promise of heights
export function heightsAlong(line, wait = HEIGHTS_WAIT_MS) {
  const key = encodeLine(line);
  if (asked.has(key)) return asked.get(key);
  const p = (async () => {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), wait);
    try {
      const res = await fetch(`${LEGS_BASE}/heights`, {
        method: "POST", headers: { "Content-Type": "text/plain" }, signal: ctrl.signal,
        body: JSON.stringify({ line: key }),
      });
      if (!res.ok) return null;
      const { elevation, elevationStep } = await res.json();
      return Array.isArray(elevation) && elevation.length > 1 && elevationStep > 0 ? { elevation, elevationStep } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();
  asked.set(key, p);
  p.then((h) => { if (!h) asked.delete(key); }); // no answer: asked again next time
  if (asked.size > ASKED_KEEP) asked.delete(asked.keys().next().value);
  return p;
}

// Heights evenly spaced step metres apart as a route keeps them: smoothed
// and counted the way A to B's are (climbOf), then cut down to the ~200
// a favourite keeps, as loops come. Returns { elevation, elevationStep,
// climb, descent }.
export function keptProfile(elevation, step) {
  const smoothed = smoothHeights(elevation, step);
  const { climb, descent } = climbOf(smoothed);
  const kept = shrinkProfile(smoothed.map((h) => Math.round(h * 10) / 10), step);
  return { ...kept, climb: Math.round(climb), descent: Math.round(descent) };
}

// Looks up what route r ({ raw: [[lon, lat], ...], ... }) lacks, its heights
// (hasProfile) and its surface (undefined: never asked), and resolves with
// what was found: { elevation, elevationStep, climb, descent } for heights
// it had none of, surface (null: nothing known there) if it had none; {}
// when nothing was missing.
export async function lookUpInfo(r) {
  const [heights, surface] = await Promise.all([
    hasProfile(r) ? null : heightsAlong(r.raw),
    r.surface === undefined ? surfaceAlong(r.raw) : undefined,
  ]);
  return { ...(heights && keptProfile(heights.elevation, heights.elevationStep)), ...(surface !== undefined && { surface }) };
}
