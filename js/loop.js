// Loop mode: round runs of a chosen distance from a start point. The start
// marker, requesting routes, smoothing, the route list, prev/next, route
// info and GPX download. The map and its shared controls come from
// js/map.js, and js/modes.js switches modes.
//
// The page supplies the route layers (js/main.js), and these element ids
// (all optional):
//   #distance (number input), .chip[data-km], #dec, #inc, #generate,
//   #route-list, #list-toggle, #prev, #next, #download, #edit, #back,
//   #route-title, #route-distance, #route-count, #list-title, #back-label,
//   #info-tab, #profile (see js/profile.js), #surface, #surface-help (see
//   js/surface.js), #list-sort, #list-sort-note, #list-menu, #list-sorts,
//   #list-dirs, #list-dir-any; and Preferences' (js/prefs.js)
// The route layers draw from the "route" source, whose lines have a "part"
// property: "all" (the whole route), "plain" and "soft" (soft ground).
// And these body classes, which the CSS reacts to:
//   has-start, loading, has-results, show-results, list-open, in-favourites,
//   has-info (the route has info to show), info-open

import { API_BASE, noAnswer, search } from "./api.js";
import { M_LAT, mLon, simplify, keptIndices, roundCorners, metresPerPixel, CORNER_PX, pointAlong, endsMeet, comesBack } from "./geometry.js";
import { finishMarker, frameOnMap, shrinkMarkers, syncMarkerSize } from "./map.js";
import { goBack } from "./modes.js";
import { createPrefs } from "./prefs.js";
import { hasProfile, heightsAt, renderProfile, sharedScale } from "./profile.js";
import { attachSurfaceHelp, fromApi, isSoft, renderSurface, reversed, runsOf, softMetres } from "./surface.js";
import { lookUpInfo } from "./routeinfo.js";
import { $, toast, unfold } from "./ui.js";

const API_URL = `${API_BASE}/routes`;
// The live service's slowest answer in the 30 days to 2026-12-14 took
// 3.5 s (median 0.5 s): "Still working…" at 10 s, given up at 20 s.
const SLOW_MS = 10000, LIMIT_MS = 20000;
const EMPTY = { type: "FeatureCollection", features: [] };
const body = document.body;

class UserError extends Error {}

// ---------- geometry ----------
// In js/geometry.js (shared with GPS art and A to B).

// ---------- marked stretches ----------

// Soft ground (js/surface.js: soft, or probably soft) is dashed on the map,
// as uncertain paths were from 2026-11-08 until surfaces replaced them on
// 2026-11-30. [[from, to], ...], indices of the route's points.
const softSpans = (s) => (s?.spans ?? []).filter(([, , g]) => isSoft(g)).map(([a, b]) => [a, b]);

// The route smoothed for the map (mpp metres per pixel), as one line plus the
// parts to draw: "plain" and "soft". Where a stretch starts or
// ends is kept through simplifying, so the parts follow the line exactly and
// meet end to end.
function shapeRoute(r, mpp) {
  const raw = r.raw;
  const kind = new Array(Math.max(raw.length - 1, 0)).fill("plain"); // per raw segment
  for (const [a, b] of softSpans(r.surface)) {
    for (let i = Math.max(0, a); i < Math.min(b, kind.length); i++) kind[i] = "soft";
  }
  const fixed = [];
  for (let i = 1; i < kind.length; i++) if (kind[i] !== kind[i - 1]) fixed.push(i);
  const kept = keptIndices(raw, mpp, fixed);
  const seg = [];
  const coords = roundCorners(kept.map((i) => raw[i]), CORNER_PX * mpp, seg);
  // Simplified segment j runs from raw point kept[j] to kept[j + 1], all of one kind.
  const parts = [];
  for (let q = 0; q < coords.length - 1; q++) {
    const k = kind[kept[seg[q]]] ?? "plain";
    const last = parts[parts.length - 1];
    if (last?.kind === k) last.to = q + 1;
    else parts.push({ kind: k, from: q, to: q + 1 });
  }
  return { coords, parts };
}


function bounds(pts) {
  const b = new maplibregl.LngLatBounds(pts[0], pts[0]);
  for (const p of pts) b.extend(p);
  return b;
}

// A small SVG of the route's shape, for the list.
export function thumbnail(pts, size = 44) {
  const k0 = mLon(pts[0][1]);
  const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
  const extent = Math.max((Math.max(...lons) - Math.min(...lons)) * k0, (Math.max(...lats) - Math.min(...lats)) * M_LAT);
  // Same idea as the map line: keep the real shape, drop only detail too
  // small to see at thumbnail size, and soften the corners a little.
  const s = roundCorners(simplify(pts, extent / 120), extent / 40);
  const kx = mLon(s[0][1]);
  const xs = s.map((p) => p[0] * kx), ys = s.map((p) => -p[1] * M_LAT);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const scale = (size - 8) / Math.max(maxX - minX, maxY - minY, 1);
  const ox = (size - (maxX - minX) * scale) / 2, oy = (size - (maxY - minY) * scale) / 2;
  const P = s.map((_, i) => [ox + (xs[i] - minX) * scale, oy + (ys[i] - minY) * scale]);
  const d = P.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  return `<svg class="thumb" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
    <path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${P[0][0].toFixed(1)}" cy="${P[0][1].toFixed(1)}" r="2.6" class="thumb-start"/>
  </svg>`;
}

// Pictures of a route's pieces (js/listexport.js): the whole route faint,
// the piece lit on it. The whole is worked out once: pieceThumbnails(raw)
// gives (the piece's points) => its SVG.
export function pieceThumbnails(raw, size = 36) {
  const kx = mLon(raw[0][1]);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [lon, lat] of raw) {
    const x = lon * kx, y = -lat * M_LAT;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const extent = Math.max(maxX - minX, maxY - minY, 1), scale = (size - 8) / extent;
  const ox = (size - (maxX - minX) * scale) / 2, oy = (size - (maxY - minY) * scale) / 2;
  const path = (pts, cls) => `<path class="${cls}" d="${roundCorners(simplify(pts, extent / 120), extent / 40)
    .map(([lon, lat], i) => `${i ? "L" : "M"}${(ox + (lon * kx - minX) * scale).toFixed(1)} ${(oy + (-lat * M_LAT - minY) * scale).toFixed(1)}`).join("")}"/>`;
  const whole = path(raw, "thumb-whole");
  return (piece) => `<svg class="thumb thumb-pieces" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">${whole}${path(piece, "thumb-piece")}</svg>`;
}

// ---------- loop mode ----------

/**
 * createLoopMode(map, ready, opts), with map and ready from createMap.
 * opts:
 *   addRouteLayers(map): add layers on the "route" source
 *   markerHTML: inner HTML for the start marker
 *   padding(): {top, bottom, left, right} to keep routes clear of the UI
 *   animate: draw the route progressively
 *   formatIndex(i): label for list numbers
 *   onExitFavourites(): favourites have closed
 * Returns the mode's controls, used by accounts (js/account.js) too, plus
 * enter() and leave() for js/modes.js.
 */
// A GPS art shape's name for Garmin courses and the export dialog (the
// route list shows the shape itself, so not its name): icons are named in
// lower case ("heart"), text icons in capitals ("RUN"), drawings "My shape".
export const shapeLabel = (name) => name[0].toUpperCase() + name.slice(1);

// A route on a card, the save sheet's and the export dialog's (UI.md "Route
// card"): its shape, the distance, its own name or else the kind and the
// start's area, and Rename (a pencil) at the end. raw: [[lon, lat]...].
export function routeWords({ raw, kind, shape, place, name }) {
  if (name) return name;
  const what = kind === "art" ? (shape ? shapeLabel(shape) : "GPS art") : kind === "loop" ? (comesBack(raw) ? "out and back" : "loop") : "route";
  return place ? `${what} · ${place}` : what;
}
const escHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const RENAME_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.4 3.6a2 2 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
export function routeCard(r) {
  return `${thumbnail(r.raw, 40)}<div class="save-route-text"><b>${(r.distance / 1000).toFixed(2)}<small> km</small></b> <span>${escHtml(routeWords(r))}</span></div>
    <button class="icon-btn close-btn route-rename" type="button" aria-label="Rename route">${RENAME_ICON}</button>`;
}

// Route r of the viewer's (a found loop, a saved or a shared route) as Export
// takes it (js/export.js, js/listexport.js). Saved routes can be any
// mode's, or just a route where it isn't known (kind, see account.js); a GPS
// art one remembers its shape (since 2026-11-17), which its name includes.
export function toExport(r) {
  const points = r.raw.map(([lon, lat]) => [lat, lon]);
  return {
    kind: r.kind,
    shape: r.shape,
    ...(r.name && { name: r.name }), // a saved route's own name
    distance: r.distance,
    points,
    share: r, // for Copy link: the route as favourites keep it
    // heights for <ele> and Garmin courses, where the route has them
    ...(r.elevation && { heights: heightsAt(r, points), climb: r.climb }),
  };
}

export function createLoopMode(map, mapReady, opts) {
  const o = { padding: () => 60, formatIndex: (i) => String(i + 1), ...opts };
  // A route's number. Favourites count from the oldest, which is 01 at the
  // bottom of the list, so a new save gets the next number rather than
  // renumbering the rest (the user, 2026-11-16; names will come later).
  const number = (i) => o.formatIndex(state.favourites ? state.routes.length - 1 - i : i);

  // shared: a shared link's route's name (showRoutes); sharedList: a shared
  // list's { id, name, savedAs? } while its routes are shown; sort: "none" (the
  // router's order), "climb" or "soft" (least first), "-climb" or "-soft"
  // (most first); dirs: the directions picked (empty: any), see Sort and filter
  const state = { start: null, routes: [], index: 0, target: 0, sort: "none", dirs: new Set(), shared: null, sharedList: null };
  let marker = null;
  let anim = 0;

  const ready = mapReady.then(() => {
    map.addSource("route", { type: "geojson", data: EMPTY });
    o.addRouteLayers?.(map);
  });

  // ----- start point -----
  function setStart(lngLat) {
    state.start = maplibregl.LngLat.convert(lngLat);
    if (!marker) {
      const el = document.createElement("div");
      el.className = "start-marker";
      el.innerHTML = o.markerHTML ?? "";
      marker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(state.start).addTo(map);
      marker.on("dragend", () => { state.start = marker.getLngLat(); });
    } else {
      marker.setLngLat(state.start);
    }
    body.classList.add("has-start");
  }
  // The start stays put while routes are on screen, so it always matches
  // them. Clicking the map leaves them to plan a new run from there; Back
  // returns to them and their start. Favourites ignore it, so a stray tap
  // while looking at a saved route doesn't drop you out, and so does a
  // shared link's view (its own, js/main.js "shared": until 2026-12-13 a tap
  // there started a new run, leaving the shared route).
  const viewingRoutes = () => body.classList.contains("show-results");
  // Other planning modes (GPS art) take the map's taps and keys themselves.
  // Saved ("favourites") and a shared link's view borrow this viewer.
  const mine = () => ["loop", "favourites", "shared"].includes(body.dataset.mode);
  // The route's start and finish shrink zoomed out (js/map.js); the start
  // alone, while planning, keeps its size.
  shrinkMarkers(map, () => {
    const r = mine() && viewingRoutes() && state.routes[state.index];
    return r ? { raw: r.raw, padding: o.padding() } : null;
  });
  map.on("click", (e) => {
    if (!mine() || body.dataset.mode === "shared") return;
    if (state.favourites && viewingRoutes()) return;
    if (viewingRoutes()) newRun();
    setStart(e.lngLat);
  });

  // ----- distance -----
  const input = $("distance");
  function setDistance(km) {
    if (!input) return;
    input.value = Math.max(1, Math.min(35, Math.round(km * 10) / 10));
    syncChips();
  }
  // The chips light up for the distance chosen, and − and + switch off at
  // 1 and 35 km, where they can't go further.
  function syncChips() {
    const v = parseFloat(input.value);
    for (const c of document.querySelectorAll(".chip[data-km]")) {
      c.classList.toggle("active", parseFloat(c.dataset.km) === v);
    }
    $("dec")?.toggleAttribute("disabled", v <= 1);
    $("inc")?.toggleAttribute("disabled", v >= 35);
  }
  // At most two digits before the point and one after (35 km is the most),
  // so "21.1", "5.5" or "30". Anything more is dropped as it's typed.
  function tidy() {
    const [whole, ...rest] = input.value.replace(",", ".").replace(/[^\d.]/g, "").split(".");
    const v = whole.slice(0, 2) + (rest.length ? "." + rest.join("").slice(0, 1) : "");
    if (v !== input.value) input.value = v;
  }
  input?.addEventListener("input", () => { tidy(); syncChips(); });
  for (const c of document.querySelectorAll(".chip[data-km]")) {
    c.addEventListener("click", () => setDistance(parseFloat(c.dataset.km)));
  }
  $("dec")?.addEventListener("click", () => setDistance((parseFloat(input.value) || 2) - 1));
  $("inc")?.addEventListener("click", () => setDistance((parseFloat(input.value) || 0) + 1));
  syncChips();

  // ----- requesting -----
  const prefs = createPrefs(); // less or more climb and soft ground (js/prefs.js)
  const busy = $("generate")?.querySelector(".t2")?.lastChild; // "Scanning…", while it searches
  const BUSY = busy?.textContent;
  async function fetchRoutes(lat, lon, km) {
    let res;
    try {
      // In the body, not the URL: URLs end up in server logs, and a start point
      // can be someone's home. A form body also avoids a CORS preflight.
      res = await search(API_URL, { method: "POST", body: new URLSearchParams({ lat, lon, distance: km, ...prefs.params() }) }, {
        slowMs: SLOW_MS, limitMs: LIMIT_MS, onSlow: () => { if (busy) busy.textContent = "Still working…"; },
      });
    } catch (err) {
      throw new UserError(noAnswer(err)); // backend unreachable, or no answer in time
    }
    if (res.status === 422) throw new UserError("No map data here yet.");
    if (!res.ok) {
      console.warn(`routes: ${res.status}`); // the code for us; people get words
      throw new UserError("Something went wrong on our side. Try again in a moment?");
    }
    return res.json();
  }

  async function generate() {
    const km = parseFloat(input?.value);
    if (!(km >= 1 && km <= 35)) return toast("Pick a distance between 1 and 35 km");
    if (!state.start) return toast("Tap the map to choose where you start");

    body.classList.add("loading");
    $("generate")?.setAttribute("disabled", "");
    try {
      const routes = await fetchRoutes(state.start.lat, state.start.lng, km);
      if (!routes.length) throw new UserError("No routes found from here. Try another start point.");
      // Where the usual search finds no loop at all, the server offers runs
      // out and back the same way (2026-12-11, the user), after the few
      // loops of any shape it may still find (2026-12-27, the user).
      // They're loops to everything else, told apart by their line (comesBack).
      const outAndBacks = routes.filter((r) => r.outAndBack).length;
      await showRoutes(
        routes.map((r) => ({
          kind: "loop", // saved with a favourite, so it's known later
          distance: r.distance, raw: r.path.map(([lat, lon]) => [lon, lat]),
          surface: fromApi(r.surface), // what the ground is like (js/surface.js)
          // heights (see js/profile.js); missing where the map has none
          ...(r.elevation && { climb: r.climb, elevation: r.elevation, elevationStep: r.elevationStep }),
        })),
        { target: km, start: state.start },
      );
      prefs.close();
      if (outAndBacks) toast(outAndBacks === routes.length ? "No loops from here, so these go out and back." : "Few loops from here, so some go out and back.");
    } catch (err) {
      toast(err instanceof UserError ? err.message : "Couldn't get routes. Check your connection.");
      console.error(err);
    } finally {
      body.classList.remove("loading");
      $("generate")?.removeAttribute("disabled");
      if (busy) busy.textContent = BUSY;
    }
  }
  $("generate")?.addEventListener("click", generate);

  // Puts a set of routes on screen: fresh results, or saved favourites, which
  // have no target distance. Opening favourites remembers exactly where loop
  // mode was (its routes, which one, and whether you were looking at them or
  // planning a new run), so exitFavourites can put it all back.
  // camera: where to put the map instead of framing the route (leaving
  // favourites: back to the view you left). shared: a shared link's route
  // (one), named so in the top bar ("Loop from Regent's Park"), with no
  // previous, next or route list (2026-11-30, the user: it looked like a
  // results page of one, "Route 01 / 1"). sharedList: a shared list's
  // routes ({ id, name }; js/share.js), named so in the list, with Save list
  // (js/saved.js).
  async function showRoutes(routes, { target = null, start, index = 0, favourites = false, sort = "none", dirs = new Set(), camera = null, shared = null, sharedList = null }) {
    if (favourites && !state.favourites) {
      state.before = {
        routes: state.routes, index: state.index, target: state.target, routeStart: state.routeStart, sort: state.sort, dirs: state.dirs, shared: state.shared, sharedList: state.sharedList,
        start: state.start, camera: { center: map.getCenter(), zoom: map.getZoom() },
        viewing: viewingRoutes(), listOpen: body.classList.contains("list-open"),
      };
    }
    if (!favourites) state.before = null;
    // Favourites, like every mode, come back as they were left: the same
    // route (if it's still saved) and the list open or closed as it was.
    // But one saved since then comes first: the newest of those, as just
    // after saving a route you expect to see it (2026-11-30, the user).
    const left = favourites ? state.favouritesLeft : null;
    if (left) {
      const fresh = routes.findIndex((r) => !left.known.has(r.id)); // newest first
      const k = fresh >= 0 ? fresh : routes.findIndex((r) => r.id === left.id);
      if (k >= 0) { index = k; start = routes[k].start ?? start; }
    }
    state.favourites = favourites;
    state.shared = favourites ? null : shared;
    state.sharedList = favourites ? null : sharedList;
    body.classList.toggle("in-favourites", favourites);
    cancelAnimationFrame(anim);
    setStart(start);
    state.target = target;
    state.routeStart = state.start;
    state.routes = routes.map((r, i) => ({ ...r, i }));
    state.index = index;
    // fresh results come in the router's order, any direction (a new
    // start's loops head other ways; the user, 2026-11-30)
    state.sort = favourites ? "none" : sort;
    state.dirs = favourites ? new Set() : dirs;
    showMenu(false);
    renderList();
    body.classList.add("has-results", "show-results");
    if (favourites && (left?.listOpen ?? true) && matchMedia("(max-width: 899px)").matches) body.classList.add("list-open");
    // a shared list's link: its rows unfold as Saved's do (js/saved.js)
    if (sharedList) unfold($("route-list"));
    marker?.setDraggable(false);
    await ready;
    show(index, true, camera);
  }

  // A favourite given a new id (account.js moveFavourite): Favourites still
  // come back on it, if it's the one they were left on.
  function favouriteMoved(from, to) {
    const left = state.favouritesLeft;
    if (left?.id === from) left.id = to;
    if (left?.known.has(from)) left.known.add(to); // the same favourite, not a new one
  }

  // Back to loop mode as it was: the routes you were looking at, or the new
  // run you were planning (with its start, even if routes from before are
  // still there to go Back to). Tells the page (opts.onExitFavourites), so
  // the shelf leaves the Favourites mode however they were closed.
  async function exitFavourites() {
    if (!state.favourites) return;
    const b = state.before;
    state.favouritesLeft = { id: state.routes[state.index]?.id, listOpen: body.classList.contains("list-open"), known: new Set(state.routes.map((r) => r.id)) };
    body.classList.remove("list-open");
    if (b.routes.length) {
      // the routes as you were looking at them, the map where you left it
      // (it re-framed the route until 2026-11-29: even after a small pan, it
      // came back elsewhere, unlike planning, which came back exactly)
      const shown = showRoutes(b.routes, { target: b.target, start: b.routeStart, index: b.index, sort: b.sort ?? "none", dirs: b.dirs ?? new Set(), camera: b.camera, shared: b.shared, sharedList: b.sharedList });
      o.onExitFavourites?.();
      if (b.viewing) {
        if (b.listOpen) body.classList.add("list-open");
        return shown;
      }
      await shown;
      newRun();
      if (b.start) setStart(b.start);
      if (mine()) map.easeTo({ ...b.camera, duration: 700 });
      return;
    }
    state.before = null;
    state.favourites = false;
    body.classList.remove("in-favourites");
    clearRoutes(b.start);
    map.easeTo({ ...b.camera, duration: 700 });
    o.onExitFavourites?.();
  }
  // No routes, as before a first search, with the start at start (none if
  // null).
  function clearRoutes(start = null) {
    newRun();
    state.routes = [];
    state.routeStart = null;
    state.index = 0;
    renderList();
    body.classList.remove("has-results");
    if (start) {
      setStart(start);
    } else {
      marker?.remove();
      marker = null;
      state.start = null;
      body.classList.remove("has-start");
    }
  }
  // Leaving a shared link's view (js/main.js "shared"): its route or list
  // goes for good (the link brings it back), and Loop is empty, the map
  // where it is (2026-12-13, the user).
  function clearShared() {
    state.shared = null;
    state.sharedList = null;
    clearRoutes();
  }

  // Swaps the list without redrawing the route, unless the one on screen
  // went. The list stays where it's scrolled to. A card that went (a
  // favourite removed) fades and shrinks away first, then the others slide
  // into place; one that came back (Undo) fades in. swap: another list
  // altogether (Saved's lists), drawn at once, as its opener unfolds it.
  let leaving = 0;
  function updateRoutes(routes, index, redraw, { swap = false } = {}) {
    const apply = () => {
      leaving = 0;
      const ul = $("route-list");
      const key = (el) => el.dataset.id;
      const before = new Map([...(ul?.children ?? [])].map((el) => [key(el), el.getBoundingClientRect()]));
      state.routes = routes.map((r, i) => ({ ...r, i }));
      state.index = index;
      renderList();
      if (redraw) show(index, false);
      else markCurrent(false);
      if (!ul || swap || calm()) return;
      for (const el of ul.children) {
        const a = before.get(key(el));
        if (!a) { el.animate([{ opacity: 0, transform: "scale(.92)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" }); continue; }
        const b = el.getBoundingClientRect();
        if (a.left !== b.left || a.top !== b.top) {
          el.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: "none" }], { duration: 300, easing: "cubic-bezier(.2, .8, .2, 1)" });
        }
      }
    };
    clearTimeout(leaving);
    if (swap) return apply();
    const keep = new Set(routes.map((r) => String(r.id ?? "")));
    const gone = [...document.querySelectorAll("#route-list .route-cell")].filter((c) => !keep.has(c.dataset.id));
    if (!gone.length || calm()) return apply();
    for (const c of gone) c.classList.add("leaving");
    leaving = setTimeout(apply, 240);
  }
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ----- views: planning a new run vs viewing routes -----
  // New search (called New run until 2026-11-30: one name in Loop and GPS
  // art, and "New run" could read as recording one): clear the route and
  // list, leaving just the map and the start pin.
  function newRun() {
    cancelAnimationFrame(anim);
    drawing = false;
    shownKey = null;
    drawRoute(null);
    body.classList.remove("show-results", "list-open");
    marker?.setDraggable(true);
    syncMarkerSize();
  }
  // Back: return to the routes from before, as they were.
  function backToRoutes() {
    if (!state.routes.length) return;
    const first = state.routes[0].raw[0];
    setStart(state.routeStart ?? first);
    body.classList.add("show-results");
    marker?.setDraggable(false);
    show(state.index);
  }
  // New search from favourites (desktop shows the button there) leaves them
  // first, so the shelf goes back to Loop.
  $("edit")?.addEventListener("click", async () => {
    if (state.favourites) await exitFavourites();
    newRun();
  });
  // Back works while a new run is being planned and routes from before are
  // there to go back to. The phone's back button does the same: js/modes.js
  // asks canGoBack() and calls goBack(), and Back and Esc go through it too
  // (goBack there), so its history entry is used up.
  const canGoBack = () => body.dataset.mode === "loop" && !state.favourites &&
    state.routes.length > 0 && body.classList.contains("has-results") && !viewingRoutes();
  $("back")?.addEventListener("click", goBack);

  // ----- list -----
  // A loop-kind route that comes back the way it went: offered where no loop
  // was found (2026-12-11). Not a name of its own: Export names it as loops
  // are named, and its row shows its place instead where it has one (Saved).
  const outAndBack = (r) => r.kind === "loop" && comesBack(r.raw);
  const icon = (path) => `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  const HEART = (i, on) => `<button class="ri-action ri-heart${on ? " on" : ""}" data-i="${i}" aria-label="Save this route" aria-pressed="${on}"><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M19 21l-7-5.5L5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1z" stroke-linejoin="miter"/></svg></button>`;
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // In Saved, every route is saved: its row has a ⋯ for its menu instead
  // (js/saved.js: Move to list…, Rename, Duplicate, Edit, Share link, Remove).
  const MORE = (i) => `<button class="ri-action ri-more" data-i="${i}" aria-label="More for route ${number(i)}" aria-haspopup="menu"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg></button>`;
  const km = (m) => (m / 1000).toFixed(2);
  // An arrow pointing the way a loop heads from its start (dirOf).
  const DIR_ICON = (deg) => `<svg viewBox="0 0 24 24" fill="currentColor" style="transform:rotate(${deg}deg)" aria-hidden="true"><path d="M12 2 19.5 21 12 16.5 4.5 21Z"/></svg>`;
  // A hill, for the climb on each row.
  const CLIMB_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 19 6.5-11 4 6.5 2.5-3.5 5 8z"/></svg>`;
  function renderList() {
    const ul = $("route-list");
    if (!ul) return;
    // One row per route: its shape, distance, number, and its climb (since
    // 2026-11-18: how far off the distance asked for, shown before, told
    // little, as all routes are close) or the area it starts in (favourites,
    // whose routes have a place key). Area names are looked up later
    // (account.js); keep the ones already shown, so redrawing the list (a
    // favourite removed) doesn't blank them.
    const places = new Map([...ul.querySelectorAll(".ri-place[data-key]")].map((p) => [p.dataset.key, p.textContent]));
    // Each also says which way it heads (found routes: Direction filters
    // by it) and, with its climb, how much soft ground it has (2026-11-30).
    ul.innerHTML = order().map((i) => state.routes[i]).map((r) => {
      const dir = !state.favourites && dirOf(r);
      const soft = r.surface ? softMetres(r.surface) : null;
      return `<li class="route-cell" data-id="${r.id ?? r.i}"><button class="route-item" data-i="${r.i}">
        ${thumbnail(r.raw, 48)}
        <span class="ri-dist">${km(r.distance)}<small> km</small></span>
        <span class="ri-meta"><span class="ri-num">${number(r.i)}</span>${dir ? `<span class="ri-dir" aria-label="heads ${DIR_NAMES[dir.name]}">${DIR_ICON(dir.bearing)}${dir.name}</span>` : ""}${r.name ? `<span class="ri-place ri-name" title="${esc(r.name)}">${esc(r.name)}</span>` : r.place ? `<span class="ri-place" data-key="${r.place}"></span>` : outAndBack(r) ? `<span class="ri-place ri-name">Out and back</span>` : ""}</span>
        <span class="ri-stats">${r.climb == null ? "" : `<span class="ri-climb" aria-label="${Math.round(r.climb)} metres of climb">${CLIMB_ICON}${Math.round(r.climb)}<small> m</small></span>`}${soft == null ? "" : `<span class="ri-soft" aria-label="${(soft / 1000).toFixed(1)} km of soft ground"><i aria-hidden="true"></i>${(soft / 1000).toFixed(1)}<small> km</small></span>`}</span>
      </button>${state.favourites && o.onRouteMenu ? MORE(r.i) : o.onRouteAction ? HEART(r.i, !!o.isFavourite?.(r)) : ""}</li>`;
    }).join("");
    for (const p of ul.querySelectorAll(".ri-place[data-key]")) p.textContent = p.title = places.get(p.dataset.key) ?? "";
    for (const b of ul.querySelectorAll(".ri-heart")) {
      b.addEventListener("click", () => o.onRouteAction(state.routes[+b.dataset.i]));
    }
    for (const b of ul.querySelectorAll(".ri-more")) {
      b.addEventListener("click", (e) => o.onRouteMenu(state.routes[+b.dataset.i], b, e));
    }
    for (const b of ul.querySelectorAll(".route-item")) {
      b.addEventListener("click", () => {
        show(+b.dataset.i);
        if (matchMedia("(max-width: 899px)").matches) body.classList.remove("list-open");
      });
    }
    if ($("route-count")) $("route-count").textContent = state.routes.length;
    // a shared link's route: its name instead of "Route 01 / 1" (CSS hides
    // previous, next, All routes and the list)
    body.classList.toggle("shared-route", !!state.shared);
    if ($("shared-tag")) $("shared-tag").textContent = $("shared-tag").title = state.shared ?? "";
    // One route (a shared link, or the last favourite) has nothing to step
    // to, so previous and next are disabled (2026-11-26, the user).
    for (const id of ["prev", "next"]) if ($(id)) $(id).disabled = state.routes.length < 2;
    renderSort();
    const name = state.favourites ? "saved" : "routes";
    if ($("list-title")) $("list-title").textContent = state.favourites ? `${state.routes.length} saved` : state.sharedList?.name ?? "Routes";
    // Phones show just "Back", so the full label is also the button's name.
    if ($("back-label")) $("back-label").textContent = `Back to ${name}`;
    $("back")?.setAttribute("aria-label", `Back to ${name}`);
    o.onListRendered?.(); // Saved's heading and lists (js/saved.js)
  }

  // ----- sort and filter -----
  // The button in the list's heading opens a menu (UI.md "Sort and filter
  // menu", 2026-11-30, the user; until then it cycled through the climb
  // sorts): Sort, by climb or soft ground, least or most first; and
  // Direction, which way the loops head from the start, any number
  // picked. The list and previous/next follow it; each route keeps its
  // number. Results only: favourites come newest first, all of them.
  const SORT_KEY = { climb: (r) => r.climb, soft: (r) => (r.surface ? softMetres(r.surface) : null) };
  const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const DIR_NAMES = { N: "north", NE: "north-east", E: "east", SE: "south-east", S: "south", SW: "south-west", W: "west", NW: "north-west" };
  // A loop's direction: where the middle of its shape lies from its start
  // (the user's definition), to the nearest of the 8: the average of
  // points every 25 m along it, so a stretch drawn with many points
  // doesn't pull it. { name, bearing (degrees, clockwise from north) }
  function dirOf(r) {
    if (r._dir?.raw === r.raw) return r._dir;
    const pts = r.raw, k = mLon(pts[0][1]);
    let sx = 0, sy = 0, n = 0, along = 0, next = 0; // metres to the segment's start, and to the next sample
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const d = Math.hypot((x1 - x0) * k, (y1 - y0) * M_LAT);
      for (; d > 0 && next <= along + d; next += 25) {
        const f = (next - along) / d;
        sx += x0 + f * (x1 - x0); sy += y0 + f * (y1 - y0); n++;
      }
      along += d;
    }
    if (!n) return null;
    const dx = (sx / n - pts[0][0]) * k, dy = (sy / n - pts[0][1]) * M_LAT;
    const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
    r._dir = { raw: r.raw, bearing, name: DIRS[Math.round(bearing / 45) % 8] };
    return r._dir;
  }
  const filtering = () => !state.favourites && state.dirs.size > 0;
  // The routes' indices in the order shown: those heading the ways picked.
  function order() {
    let idx = state.routes.map((_, i) => i);
    if (state.favourites) return idx;
    if (filtering()) idx = idx.filter((i) => state.dirs.has(dirOf(state.routes[i])?.name));
    if (state.sort === "none") return idx;
    const most = state.sort.startsWith("-"), key = SORT_KEY[state.sort.replace("-", "")];
    return idx.sort((a, b) => {
      const ka = key(state.routes[a]), kb = key(state.routes[b]);
      if (ka == null || kb == null) return (ka == null) - (kb == null) || a - b; // none last
      return (most ? kb - ka : ka - kb) || a - b;
    });
  }
  function renderSort() {
    const btn = $("list-sort");
    if (!btn) return;
    // found routes only: Saved and a shared list keep their owner's order,
    // and the list's heading needs the room (Save list, its name)
    const can = !state.favourites && !state.sharedList && state.routes.length > 0;
    const one = state.routes.length < 2; // nothing to sort: shown but disabled, like previous and next
    btn.hidden = !can;
    btn.disabled = one;
    if (!can || one) { state.sort = "none"; state.dirs = new Set(); showMenu(false); }
    btn.setAttribute("aria-pressed", String(state.sort !== "none" || filtering()));
    const shown = order().length;
    if ($("list-sort-note")) $("list-sort-note").textContent = can && filtering() ? `${shown} of ${state.routes.length}` : "";
    // the menu: the sort chosen (by soft ground only where routes know it), and each direction with its count
    for (const c of document.querySelectorAll("#list-sorts .chip")) {
      const on = c.dataset.sort === state.sort;
      c.classList.toggle("active", on);
      c.setAttribute("aria-checked", on);
      c.hidden = c.dataset.sort.endsWith("soft") && !state.routes.some((r) => r.surface);
      c.disabled = c.dataset.sort.endsWith("climb") && !state.routes.some((r) => r.climb != null);
    }
    const counts = Object.fromEntries(DIRS.map((d) => [d, 0]));
    for (const r of state.routes) { const d = dirOf(r)?.name; if (d) counts[d]++; }
    const cell = (d) => {
      const on = state.dirs.has(d), n = counts[d];
      return `<button type="button" data-dir="${d}" aria-pressed="${on}" ${n ? "" : "disabled"} aria-label="${DIR_NAMES[d]}, ${n} ${n === 1 ? "loop" : "loops"}">${d}<small>${n}</small></button>`;
    };
    const dirs = $("list-dirs");
    if (dirs) dirs.innerHTML = `${cell("NW")}${cell("N")}${cell("NE")}${cell("W")}<span class="compass-start" aria-hidden="true"><i></i></span>${cell("E")}${cell("SW")}${cell("S")}${cell("SE")}`;
    if ($("list-dir-any")) $("list-dir-any").hidden = !state.dirs.size;
  }
  // The list's new first route is shown, as the list changes under it.
  function resorted() {
    renderList();
    $("route-list")?.scrollTo({ top: 0, behavior: calm() ? "auto" : "smooth" });
    const first = order()[0];
    if (first != null && first !== state.index) show(first, false);
  }
  function showMenu(on) {
    const menu = $("list-menu"), btn = $("list-sort");
    if (!menu || !btn) return;
    if (on) {
      const list = menu.parentElement.getBoundingClientRect(), b = btn.getBoundingClientRect();
      menu.style.top = `${b.bottom - list.top + 6}px`;
    }
    menu.hidden = !on;
    btn.setAttribute("aria-expanded", on);
  }
  $("list-sort")?.addEventListener("click", () => showMenu($("list-menu").hidden));
  $("list-sorts")?.addEventListener("click", (e) => {
    const c = e.target.closest(".chip");
    if (!c || c.dataset.sort === state.sort) return;
    state.sort = c.dataset.sort;
    resorted();
  });
  $("list-dirs")?.addEventListener("click", (e) => {
    const c = e.target.closest("button[data-dir]");
    if (!c || c.disabled) return;
    const d = c.dataset.dir, focused = document.activeElement === c;
    if (state.dirs.has(d)) state.dirs.delete(d);
    else state.dirs.add(d);
    resorted();
    // drawn again, so the keyboard's place is put back
    if (focused) $("list-dirs").querySelector(`[data-dir="${d}"]`)?.focus();
  });
  $("list-dir-any")?.addEventListener("click", () => {
    state.dirs = new Set();
    resorted();
    $("list-sort")?.focus();
  });
  // a tap anywhere else closes it
  document.addEventListener("pointerdown", (e) => {
    const menu = $("list-menu");
    if (menu && !menu.hidden && !menu.contains(e.target) && !$("list-sort").contains(e.target)) showMenu(false);
  }, true);
  // The next or previous route in the list's order.
  function step(by) {
    const o = order();
    if (o.length < 2 && o[0] === state.index) return; // the arrow keys too
    const at = o.indexOf(state.index); // -1: the route on screen is filtered out
    show(o[at < 0 ? (by > 0 ? 0 : o.length - 1) : (at + by + o.length) % o.length]);
  }

  // All routes (phones) keeps its words in every mode, Saved and a shared
  // list's link too (2026-12-09, the user: a list's own name there could be
  // long, or say little)
  $("list-toggle")?.addEventListener("click", () => body.classList.toggle("list-open"));
  // Opens or closes the route list, like the All routes button. Only on
  // phones: on wide screens the list is always beside the routes.
  function toggleList() {
    if (viewingRoutes() && state.routes.length && matchMedia("(max-width: 899px)").matches) body.classList.toggle("list-open");
  }

  // ----- route info -----
  // A drawer above the route controls, opened from the tab on the panel's
  // top edge: the climb's chart and what the ground is like (surface,
  // since 2026-11-30: it replaced the warning about uncertain paths and
  // its amber dot). A route kept without heights or a surface (a favourite
  // or shared link from before, GPS art until 2026-12-03) has them looked
  // up when it's shown, and a favourite keeps them (js/routeinfo.js). The
  // tab shows whenever there's something in it.
  function renderInfo(r) {
    if ((r.surface === undefined || (!hasProfile(r) && !r.heightsAsked)) && !r.surfaceAsking) askInfo(r);
    const s = r.surface ?? null;
    body.classList.toggle("has-info", hasProfile(r) || !!s || !!r.surfaceAsking);
    profileRoute = r;
    if ($("loop-reverse")) $("loop-reverse").hidden = !canReverse();
    drawProfile();
    // without heights there's no chart to draw the bar along: the surface has one of its own
    renderSurface($("surface"), s, { bar: s && !hasProfile(r) ? runsOf(r.raw, s.spans, r.distance) : null, pending: !s && !!r.surfaceAsking });
  }
  attachSurfaceHelp($("surface")?.querySelector(".help-btn"), $("surface-help"));
  // A kept route without heights or a surface: asked for once
  // (js/routeinfo.js keeps the answers while the page is open). r.surface
  // null: none known there; heightsAsked: asked, whether or not any came.
  // A favourite keeps what came (opts.onInfo).
  function askInfo(r) {
    r.surfaceAsking = true; // what the drawer says while it's asked: "Looking up the surface…"
    r.heightsAsked = true;
    lookUpInfo(r).then((got) => {
      const fill = (x) => {
        Object.assign(x, got);
        x.heightsAsked = true;
        x.surfaceAsking = false;
        // an open route's finish sits at the chart's end
        const finish = got.elevation && x.marks?.find((m) => m.kind === "finish");
        if (finish) finish.m = got.elevationStep * (got.elevation.length - 1);
      };
      fill(r);
      for (const x of state.routes) if (x !== r && x.raw === r.raw) fill(x);
      // still on screen: shown, with its chart and its soft ground dashed
      const now = state.routes[state.index];
      if (now?.raw === r.raw) {
        delete now.cache;
        if (viewingRoutes()) renderInfo(now);
        if (viewingRoutes() && !drawing) { shownKey = zoomKey(); drawRoute(shapeAt(now, shownKey)); }
      }
      renderList();
      if (got.surface || got.elevation) o.onInfo?.(r);
    });
  }
  // The elevation profile: drawn to the drawer's width, so again when that
  // changes (it's 0 while the drawer is shut); dragging along it puts a dot
  // on the route where you are.
  let profileRoute = null, profileWidth = "", pointMarker = null; // profileWidth: the size drawn at
  if ($("profile") && "ResizeObserver" in window) {
    new ResizeObserver(([e]) => {
      const size = `${Math.round(e.contentRect.width)}x${Math.round(e.contentRect.height)}`;
      // Shut (0 wide), whatever was drawn meanwhile was drawn blind, so the
      // next time it shows it's drawn again, at whatever size it is then.
      // (It once kept the old size and so a chart drawn while shut, too
      // narrow and too tall for short screens: 2026-11-18.)
      if (e.contentRect.width === 0) profileWidth = "";
      else if (size !== profileWidth && profileRoute) {
        profileWidth = size;
        drawProfile();
      }
    }).observe($("profile").querySelector(".profile-chart"));
  }
  // Routes found together share a scale (see profile.js); favourites,
  // from all over, each have their own.
  let scaleOf = null, scale = null;
  function drawProfile() {
    if (state.target === null) scale = null;
    else if (scaleOf !== state.routes) {
      scaleOf = state.routes;
      scale = sharedScale(state.routes, state.target);
    }
    renderProfile($("profile"), profileRoute, { onPoint: markPoint, scale: state.target === null ? null : scale });
  }
  function markPoint(f) {
    if (f === null || !profileRoute) {
      pointMarker?.remove();
      pointMarker = null;
      return;
    }
    const at = pointAlong(profileRoute.raw, f);
    if (!pointMarker) {
      const el = document.createElement("div");
      el.className = "profile-dot";
      pointMarker = new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map);
    } else {
      pointMarker.setLngLat(at);
    }
  }

  // Focus (js/modes.js): the route on screen, framed as when it's shown,
  // or before there is one (planning) the start. Nothing before a start.
  const canFocus = () => viewingRoutes() || !!state.start;
  function focus() {
    const r = viewingRoutes() && state.routes[state.index];
    if (r) frameOnMap(map, r.raw, o.padding());
    else if (state.start) frameOnMap(map, [state.start.toArray()], o.padding());
  }

  // Opening it makes the panel taller, so frame the route again above it.
  function refit() {
    const r = state.routes[state.index];
    const target = r && map.cameraForBounds(bounds(r.raw), { padding: o.padding(), maxZoom: 16 });
    if (target) map.easeTo({ ...target, duration: 400 });
  }
  $("info-tab")?.addEventListener("click", () => {
    const open = body.classList.toggle("info-open");
    $("info-tab").setAttribute("aria-expanded", open);
    refit();
  });

  // ----- showing a route -----
  // The route source holds the whole line, part "all" (for the halo), and
  // its parts (see shapeRoute), cut to the first n points while the route
  // draws itself in.
  function drawRoute(shape, n = Infinity) {
    const src = map.getSource("route");
    if (!src) return;
    if (!shape) return src.setData(EMPTY);
    const end = Math.min(n, shape.coords.length) - 1; // last point drawn
    const line = (part, coordinates) => ({ type: "Feature", properties: { part }, geometry: { type: "LineString", coordinates } });
    const features = [line("all", shape.coords.slice(0, end + 1))];
    for (const p of shape.parts) {
      if (p.from >= end) break;
      features.push(line(p.kind, shape.coords.slice(p.from, Math.min(p.to, end) + 1)));
    }
    src.setData({ type: "FeatureCollection", features });
  }

  // Smoothing is fixed in screen pixels, so it looks the same at every zoom:
  // drop detail smaller than ~1px, then round corners with a ~6px radius.
  // On the ground that's a few metres up close (exact roads) and more when
  // zoomed out, but it never cuts across blocks. Past the zoom that fits the
  // whole route it stops growing. Cached per route for each half zoom level.
  const half = (z) => Math.round(z * 2) / 2;
  const zoomKey = () => half(map.getZoom());
  function fitKey(r) {
    r.fitKey ??= half(map.cameraForBounds(bounds(r.raw), { padding: o.padding(), maxZoom: 16 })?.zoom ?? 13);
    return r.fitKey;
  }
  function shapeAt(r, key) {
    key = Math.max(key, fitKey(r));
    r.cache ??= new Map();
    if (!r.cache.has(key)) r.cache.set(key, shapeRoute(r, metresPerPixel(key, r.raw[0][1])));
    return r.cache.get(key);
  }

  let drawing = false;
  let shownKey = null;
  // Re-smooth once the zoom gesture ends, not during it: swapping the line
  // mid-pinch makes the map re-process it and stutter under your fingers.
  map.on("zoomend", () => {
    const r = state.routes[state.index];
    const key = zoomKey();
    // Only while routes are on screen: after New search the map is blank.
    if (!r || drawing || !viewingRoutes() || key === shownKey) return;
    shownKey = key;
    drawRoute(shapeAt(r, key));
  });

  // Scroll only the list itself so the selected route is visible.
  // (scrollIntoView would also scroll the page while the list slides in.)
  function scrollListTo(item) {
    const list = $("route-list");
    if (!list) return;
    const l = list.getBoundingClientRect(), r = item.getBoundingClientRect();
    if (r.top < l.top) list.scrollBy({ top: r.top - l.top - 8, behavior: "smooth" });
    else if (r.bottom > l.bottom) list.scrollBy({ top: r.bottom - l.bottom + 8, behavior: "smooth" });
  }

  // scroll: whether the list scrolls to the route (not when it changes under you)
  // camera: where the map goes instead of framing the route
  function show(i, scroll = true, camera = null) {
    if (!state.routes.length) return;
    state.index = (i + state.routes.length) % state.routes.length;
    const r = state.routes[state.index];
    if (r.start) setStart(r.start); // saved routes each have their own start
    finish?.remove(); // back once the route has drawn in to it
    renderInfo(r); // first: it changes the panel's height, which framing allows for

    const target = map.cameraForBounds(bounds(r.raw), { padding: o.padding(), maxZoom: 16 });
    const key = target ? Math.round(target.zoom * 2) / 2 : zoomKey();

    cancelAnimationFrame(anim);
    if (o.animate) drawProgressively(r, key);
    else { drawRoute(shapeAt(r, key)); shownKey = key; placeFinish(r); }

    // Not once another mode has the map: leaving favourites for GPS art
    // shows loop's routes again, but art puts its own view back.
    if (mine() && (camera || target)) map.easeTo({ ...(camera ?? target), duration: 700 });

    markCurrent(scroll);
    syncMarkerSize();
    o.onShow?.(state.index, r);
  }

  // A route that ends away from its start (A to B or GPS art favourites)
  // shows its finish there, once the line has drawn in to it; one that
  // ends at its start has the start marker for both. Hidden by CSS once
  // the routes leave the screen.
  let finish = null;
  function placeFinish(r) {
    if (endsMeet(r.raw)) return finish?.remove();
    finish ??= finishMarker("loop-finish");
    finish.setLngLat(r.raw.at(-1)).addTo(map);
    marker?.addTo(map); // the start on top, where the two are close
  }

  function markCurrent(scroll = true) {
    const r = state.routes[state.index];
    if ($("route-title")) $("route-title").textContent = number(state.index);
    // "Morning loop · 02 / 37" for a saved route with a name of its own, else "Route 02 / 37"
    if ($("route-word")) $("route-word").textContent = r.name ? `${r.name} ·` : outAndBack(r) ? "Out and back ·" : "Route";
    if ($("route-distance")) $("route-distance").textContent = km(r.distance);
    renderInfo(r);
    for (const b of document.querySelectorAll(".route-item")) {
      const on = +b.dataset.i === state.index;
      b.classList.toggle("selected", on);
      b.setAttribute("aria-current", on);
      if (on && scroll) scrollListTo(b);
    }
  }

  // Draws the route in from the start, using the smoothing for the zoom
  // the camera is heading to.
  function drawProgressively(r, key) {
    const shape = shapeAt(r, key);
    const t0 = performance.now(), dur = 1400;
    drawing = true;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      drawRoute(shape, Math.max(2, Math.ceil(e * shape.coords.length)));
      if (k < 1) { anim = requestAnimationFrame(step); return; }
      drawing = false;
      shownKey = zoomKey();
      drawRoute(shapeAt(r, shownKey));
      placeFinish(r);
    };
    anim = requestAnimationFrame(step);
  }

  // ----- reversing -----
  // The route on screen the other way round (the user, 2026-11-29: the
  // button before "Elevation", as in A to B): the same line run back,
  // drawn in again from the start so you see which way it goes now; the
  // map stays where it is. It stays reversed while you look at the others.
  // Found routes only: a favourite is changed in Edit, and saved and shared
  // routes carry their waypoints and finish, which this doesn't turn round.
  const canReverse = () => !state.favourites && state.target !== null;
  function reverseRoute() {
    const r = viewingRoutes() && canReverse() && state.routes[state.index];
    if (!r) return;
    const last = r.raw.length - 1;
    r.raw = [...r.raw].reverse();
    if (r.elevation) r.elevation = [...r.elevation].reverse();
    if (r.surface) r.surface = reversed(r.surface, last);
    if (r.descent != null) [r.climb, r.descent] = [r.descent, r.climb];
    // what was made from the line: its smoothed shapes, its chart, and its
    // line and id (account.js), as the other way round it's another favourite
    delete r.cache; delete r._drawn; delete r.line; delete r.id;
    cancelAnimationFrame(anim);
    finish?.remove();
    renderInfo(r);
    const key = zoomKey();
    if (o.animate) drawProgressively(r, key);
    else { drawRoute(shapeAt(r, key)); shownKey = key; placeFinish(r); }
    o.onShow?.(state.index, r); // the heart: saved this way round or not
  }
  $("loop-reverse")?.addEventListener("click", reverseRoute);

  $("prev")?.addEventListener("click", () => step(-1));
  $("next")?.addEventListener("click", () => step(1));
  addEventListener("keydown", (e) => {
    if (!mine() || !state.routes.length || document.querySelector("dialog[open]")) return;
    if (e.key === "Escape") {
      if (!$("list-menu")?.hidden) { showMenu(false); $("list-sort")?.focus(); }
      else if (body.classList.contains("list-open")) body.classList.remove("list-open");
      else if (!viewingRoutes()) goBack();
      else exitFavourites();
      return;
    }
    if (!viewingRoutes() || e.target.tagName === "INPUT") return;
    if (e.key === "ArrowLeft") step(-1);
    if (e.key === "ArrowRight") step(1);
  });

  // ----- export -----
  // A GPX file, or the Export dialog where Garmin is available (export.js).
  $("download")?.addEventListener("click", () => {
    const r = state.routes[state.index];
    if (r) o.exportRoute?.(toExport(r));
  });

  // Switching modes. Loop is the only planning mode so far, so there's
  // nothing to hide yet; when others arrive, leave() should clear the route
  // and start marker from the map and enter() put them back. Favourites
  // borrow this mode's route viewer for now (see main.js).
  const enter = () => {};
  const leave = () => {};
  // Its view kept only while it has a start or routes: empty, coming back
  // leaves the map where it is (2026-11-30, the user: after finding
  // yourself in A to B, Loop jumped back to Regent's Park).
  const keepsView = canFocus;

  // The route on screen (found routes, or favourites), for Edit; null while planning.
  const currentRoute = () => (viewingRoutes() ? state.routes[state.index] ?? null : null);
  // its number as the list shows it ("03"; a favourite's counts up from the oldest)
  const currentNumber = () => number(state.index);
  return { map, state, show, showRoutes, updateRoutes, exitFavourites, clearShared, favouriteMoved, toggleList, toast, setStart, enter, leave, canGoBack, goBack: backToRoutes, canFocus, focus, keepsView, currentRoute, currentNumber };
}
