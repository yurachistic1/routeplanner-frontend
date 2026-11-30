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
//   #info-tab, #info-list, #info-legend, #profile (see js/profile.js),
//   #list-sort, #list-sort-note
// The route layers draw from the "route" source, whose lines have a "part"
// property: "all" (the whole route), "plain" and "country".
// And these body classes, which the CSS reacts to:
//   has-start, loading, has-results, show-results, list-open, in-favourites,
//   has-info (the route has info to show), has-warnings, info-open

import { API_BASE } from "./api.js";
import { M_LAT, mLon, simplify, keptIndices, roundCorners, metresPerPixel, CORNER_PX, pointAlong, endsMeet } from "./geometry.js";
import { finishMarker, frameOnMap, shrinkMarkers, syncMarkerSize } from "./map.js";
import { goBack } from "./modes.js";
import { hasProfile, heightsAt, renderProfile, sharedScale } from "./profile.js";
import { $, toast } from "./ui.js";

const API_URL = `${API_BASE}/routes`;
const EMPTY = { type: "FeatureCollection", features: [] };
const body = document.body;

class UserError extends Error {}

// ---------- geometry ----------
// In js/geometry.js (shared with GPS art and A to B).

// ---------- marked stretches ----------

// Route info warns about uncertain paths (the backend's countryside paths:
// untagged surface, outside towns and parks) from COUNTRY_WARN_M metres in
// all: even 100 m of path can be through brambles (the user, 2026-11-08).
// The map marks the same stretches, dashed. Roads without a sidewalk were
// warned about and marked in red too, until the user found the sidewalk data
// too patchy to trust (2026-11-09).
const COUNTRY_WARN_M = 100;
const MARK_NAMES = { country: "Uncertain path" };

// [kind, [[from, to], ...]] for each kind to mark. from and to index the
// route's points.
function marks(info) {
  const out = [];
  if (info?.countryPaths >= COUNTRY_WARN_M && info.countryPathSpans?.length) out.push(["country", info.countryPathSpans]);
  return out;
}

// The route smoothed for the map (mpp metres per pixel), as one line plus the
// parts to draw: "plain" and "country". Where a stretch starts or
// ends is kept through simplifying, so the parts follow the line exactly and
// meet end to end.
function shapeRoute(r, mpp) {
  const raw = r.raw;
  const kind = new Array(Math.max(raw.length - 1, 0)).fill("plain"); // per raw segment
  for (const [k, spans] of marks(r.info)) {
    for (const [a, b] of spans) {
      for (let i = Math.max(0, a); i < Math.min(b, kind.length); i++) if (kind[i] === "plain") kind[i] = k;
    }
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

export function createLoopMode(map, mapReady, opts) {
  const o = { padding: () => 60, formatIndex: (i) => String(i + 1), ...opts };
  // A route's number. Favourites count from the oldest, which is 01 at the
  // bottom of the list, so a new save gets the next number rather than
  // renumbering the rest (the user, 2026-11-16; names will come later).
  const number = (i) => o.formatIndex(state.favourites ? state.routes.length - 1 - i : i);

  const state = { start: null, routes: [], index: 0, target: 0, sort: 0, shared: null }; // shared: a shared link's route's name (showRoutes); sort: 0 the router's order, 1 lowest climb first, -1 highest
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
  // while looking at a saved route doesn't drop you out.
  const viewingRoutes = () => body.classList.contains("show-results");
  // Other planning modes (GPS art) take the map's taps and keys themselves.
  const mine = () => ["loop", "favourites"].includes(body.dataset.mode);
  // The route's start and finish shrink zoomed out (js/map.js); the start
  // alone, while planning, keeps its size.
  shrinkMarkers(map, () => {
    const r = mine() && viewingRoutes() && state.routes[state.index];
    return r ? { raw: r.raw, padding: o.padding() } : null;
  });
  map.on("click", (e) => {
    if (!mine()) return;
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
  async function fetchRoutes(lat, lon, km) {
    let res;
    try {
      // In the body, not the URL: URLs end up in server logs, and a start point
      // can be someone's home. A form body also avoids a CORS preflight.
      res = await fetch(API_URL, { method: "POST", body: new URLSearchParams({ lat, lon, distance: km }) });
    } catch {
      return null; // backend unreachable
    }
    if (res.status === 422) throw new UserError("No map data here yet. Only the UK for now.");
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
      if (routes === null) throw new UserError("Can't reach the server. Check your connection and try again.");
      if (!routes.length) throw new UserError("No routes found from here. Try another start point.");
      await showRoutes(
        routes.map((r) => ({
          kind: "loop", // saved with a favourite, so it's known later
          distance: r.distance, raw: r.path.map(([lat, lon]) => [lon, lat]),
          info: { countryPaths: r.countryPaths || 0, countryPathSpans: r.countryPathSpans ?? [] },
          // heights (see js/profile.js); missing where the map has none
          ...(r.elevation && { climb: r.climb, elevation: r.elevation, elevationStep: r.elevationStep }),
        })),
        { target: km, start: state.start },
      );
    } catch (err) {
      toast(err instanceof UserError ? err.message : "Couldn't get routes. Check your connection.");
      console.error(err);
    } finally {
      body.classList.remove("loading");
      $("generate")?.removeAttribute("disabled");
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
  // results page of one, "Route 01 / 1").
  async function showRoutes(routes, { target = null, start, index = 0, favourites = false, sort = 0, camera = null, shared = null }) {
    if (favourites && !state.favourites) {
      state.before = {
        routes: state.routes, index: state.index, target: state.target, routeStart: state.routeStart, sort: state.sort, shared: state.shared,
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
    body.classList.toggle("in-favourites", favourites);
    cancelAnimationFrame(anim);
    setStart(start);
    state.target = target;
    state.routeStart = state.start;
    state.routes = routes.map((r, i) => ({ ...r, i }));
    state.index = index;
    state.sort = favourites ? 0 : sort; // fresh results come in the router's order
    renderList();
    body.classList.add("has-results", "show-results");
    if (favourites && (left?.listOpen ?? true) && matchMedia("(max-width: 899px)").matches) body.classList.add("list-open");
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
      const shown = showRoutes(b.routes, { target: b.target, start: b.routeStart, index: b.index, sort: b.sort ?? 0, camera: b.camera, shared: b.shared });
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
    newRun();
    state.routes = [];
    state.routeStart = null;
    state.index = 0;
    renderList();
    body.classList.remove("has-results");
    if (b.start) {
      setStart(b.start);
    } else {
      marker?.remove();
      marker = null;
      state.start = null;
      body.classList.remove("has-start");
    }
    map.easeTo({ ...b.camera, duration: 700 });
    o.onExitFavourites?.();
  }

  // Swaps the list without redrawing the route, unless the one on screen
  // went. The list stays where it's scrolled to. A card that went (a
  // favourite removed) fades and shrinks away first, then the others slide
  // into place; one that came back (Undo) fades in.
  let leaving = 0;
  function updateRoutes(routes, index, redraw) {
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
      if (!ul || calm()) return;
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
  const icon = (path) => `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  const HEART = (i, on) => `<button class="ri-action ri-heart${on ? " on" : ""}" data-i="${i}" aria-label="Favourite this route" aria-pressed="${on}">${icon("M12 20.5S3 15 3 8.8A4.8 4.8 0 0 1 12 6.5a4.8 4.8 0 0 1 9 2.3C21 15 12 20.5 12 20.5z")}</button>`;
  const km = (m) => (m / 1000).toFixed(2);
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
    const places = new Map([...ul.querySelectorAll(".ri-place")].map((p) => [p.dataset.key, p.textContent]));
    ul.innerHTML = order().map((i) => state.routes[i]).map((r) => {
      return `<li class="route-cell" data-id="${r.id ?? r.i}"><button class="route-item" data-i="${r.i}">
        ${thumbnail(r.raw, 48)}
        <span class="ri-dist">${km(r.distance)}<small> km</small></span>
        <span class="ri-meta"><span class="ri-num">${number(r.i)}</span>${r.info && warnings(r.info).length ? `<i class="ri-dot" role="img" aria-label="has warnings"></i>` : ""}${r.place ? `<span class="ri-place" data-key="${r.place}"></span>` : ""}</span>
        ${r.climb == null ? "" : `<span class="ri-climb" aria-label="${Math.round(r.climb)} metres of climb">${CLIMB_ICON}${Math.round(r.climb)}<small> m</small></span>`}
      </button>${o.onRouteAction ? HEART(r.i, !!o.isFavourite?.(r)) : ""}</li>`;
    }).join("");
    for (const p of ul.querySelectorAll(".ri-place")) p.textContent = p.title = places.get(p.dataset.key) ?? "";
    for (const b of ul.querySelectorAll(".ri-action")) {
      b.addEventListener("click", () => o.onRouteAction(state.routes[+b.dataset.i]));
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
    const name = state.favourites ? "favourites" : "routes";
    if ($("list-title")) $("list-title").textContent = state.favourites ? `${state.routes.length} saved` : "Routes";
    if ($("list-toggle")) $("list-toggle").textContent = `All ${name}`;
    // Phones show just "Back", so the full label is also the button's name.
    if ($("back-label")) $("back-label").textContent = `Back to ${name}`;
    $("back")?.setAttribute("aria-label", `Back to ${name}`);
  }

  // ----- sorting by climb -----
  // The button in the list's heading (2026-11-18, the user): the router's
  // order, then lowest climb first, then highest first, then back. The list
  // and previous/next follow it; each route keeps its number. Results only:
  // favourites come newest first.
  const SORTS = {
    0: { label: "Sort by climb", note: "" },
    1: { label: "Sorted by climb, lowest first. Sort highest first", note: "Lowest first" },
    [-1]: { label: "Sorted by climb, highest first. Back to the usual order", note: "Highest first" },
  };
  const BARS = {
    0: ["M17.5 6h4", "M17.5 11.5h4", "M17.5 17h4"],
    1: ["M19.5 6h2", "M18 11.5h3.5", "M16 17h5.5"],
    [-1]: ["M16 6h5.5", "M18 11.5h3.5", "M19.5 17h2"],
  };
  // The routes' indices in the order shown.
  function order() {
    const idx = state.routes.map((_, i) => i);
    if (!state.sort || state.favourites) return idx;
    const climb = (i) => state.routes[i].climb;
    return idx.sort((a, b) => {
      const ca = climb(a), cb = climb(b);
      if (ca == null || cb == null) return (ca == null) - (cb == null) || a - b; // none last
      return state.sort * (ca - cb) || a - b;
    });
  }
  function renderSort() {
    const btn = $("list-sort");
    if (!btn) return;
    const can = !state.favourites && state.routes.some((r) => r.climb != null);
    // and one route has nothing to sort: shown but disabled, like previous
    // and next, in the usual order
    const one = state.routes.length < 2;
    btn.hidden = !can;
    btn.disabled = one;
    if (!can || one) state.sort = 0;
    btn.dataset.sort = state.sort === 1 ? "asc" : state.sort === -1 ? "desc" : "none";
    // the bars beside the hill: equal unsorted, growing for lowest first,
    // shrinking for highest first (set here, as Safari can't style a path)
    const bars = BARS[state.sort];
    btn.querySelectorAll(".sort-bar").forEach((p, k) => p.setAttribute("d", bars[k]));
    btn.setAttribute("aria-pressed", String(!!state.sort));
    btn.setAttribute("aria-label", SORTS[state.sort].label);
    btn.title = SORTS[state.sort].label;
    if ($("list-sort-note")) $("list-sort-note").textContent = can && !one ? SORTS[state.sort].note : "";
  }
  // Each tap selects the list's new first route (the flattest, the
  // hilliest, or the router's first), 2026-11-18, the user.
  $("list-sort")?.addEventListener("click", () => {
    state.sort = state.sort === 0 ? 1 : state.sort === 1 ? -1 : 0;
    renderList();
    $("route-list")?.scrollTo({ top: 0, behavior: calm() ? "auto" : "smooth" });
    show(order()[0], false);
  });
  // The next or previous route in the list's order.
  function step(by) {
    const o = order();
    if (o.length < 2) return; // the arrow keys too
    const at = o.indexOf(state.index);
    show(o[(at + by + o.length) % o.length]);
  }

  $("list-toggle")?.addEventListener("click", () => body.classList.toggle("list-open"));
  // Opens or closes the route list, like the All routes button. Only on
  // phones: on wide screens the list is always beside the routes.
  function toggleList() {
    if (viewingRoutes() && state.routes.length && matchMedia("(max-width: 899px)").matches) body.classList.toggle("list-open");
  }

  // ----- route info -----
  // A drawer above the route controls, opened from the tab on the panel's
  // top edge: what to know about the route before running it. Warnings are
  // honest about what the map data can't promise. Only warnings show:
  // nothing to flag, or no path details saved (GPS art favourites, loops
  // saved before 2026-11-08), says nothing (the user, 2026-11-29; there
  // were "Nothing to flag" and "No path details" lines). The tab shows
  // whenever there's something in it, heights or a warning.
  const kmText = (m) => `${(m / 1000).toFixed(1)} km`;
  function warnings(info) {
    const out = [];
    if (info.countryPaths >= COUNTRY_WARN_M) {
      out.push({ title: `${kmText(info.countryPaths)} on uncertain paths`, text: "We don't know their surface or whether they're looked after, so they may not be good for running in all conditions." });
    }
    return out;
  }
  function renderInfo(r) {
    const list = $("info-list");
    const w = r.info ? warnings(r.info) : [];
    body.classList.toggle("has-info", hasProfile(r) || w.length > 0);
    profileRoute = r;
    if ($("loop-reverse")) $("loop-reverse").hidden = !canReverse();
    drawProfile();
    body.classList.toggle("has-warnings", w.length > 0);
    if (!list) return;
    list.innerHTML = w.map((x) => `<li class="warn"><span class="info-mark" aria-hidden="true">!</span><div><b>${x.title}</b><span>${x.text}</span></div></li>`).join("");
    // A key to how the map marks them.
    const legend = $("info-legend");
    if (legend) {
      legend.innerHTML = marks(r.info)
        .map(([kind]) => `<span class="key key-${kind}"><i aria-hidden="true"></i>${MARK_NAMES[kind]}</span>`).join("");
    }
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
    if (r.info?.countryPathSpans) {
      r.info = { ...r.info, countryPathSpans: r.info.countryPathSpans.map(([a, b]) => [last - b, last - a]).reverse() };
    }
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
      if (body.classList.contains("list-open")) body.classList.remove("list-open");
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
    if (!r) return;
    // Favourites can be any mode's, or just a route where it isn't known
    // (kind, see account.js); a GPS art favourite remembers its shape (since
    // 2026-11-17), which its name in export.js includes.
    const points = r.raw.map(([lon, lat]) => [lat, lon]);
    o.exportRoute?.({
      kind: r.kind,
      shape: r.shape,
      distance: r.distance,
      points,
      share: r, // for Copy link: the route as favourites keep it
      // heights for <ele> and Garmin courses, where the route has them
      ...(r.elevation && { heights: heightsAt(r, points), climb: r.climb }),
    });
  });

  // Switching modes. Loop is the only planning mode so far, so there's
  // nothing to hide yet; when others arrive, leave() should clear the route
  // and start marker from the map and enter() put them back. Favourites
  // borrow this mode's route viewer for now (see main.js).
  const enter = () => {};
  const leave = () => {};

  // The route on screen (found routes, or favourites), for Edit; null while planning.
  const currentRoute = () => (viewingRoutes() ? state.routes[state.index] ?? null : null);
  // its number as the list shows it ("03"; a favourite's counts up from the oldest)
  const currentNumber = () => number(state.index);
  return { map, state, show, showRoutes, updateRoutes, exitFavourites, favouriteMoved, toggleList, toast, setStart, enter, leave, canGoBack, goBack: backToRoutes, canFocus, focus, currentRoute, currentNumber };
}
