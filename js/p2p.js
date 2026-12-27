// A to B mode (built 2026-11-20, frontend first; design in ROADMAP "A to
// B", mockups in designs/p2p-mockups/). Tap the map to place points: the
// first is the start, the next the finish, and each tap after that makes
// the old finish a via point and goes on to the new finish. No Generate, no
// distance: the route is whatever you tap.
//
// Each leg is routed the way chosen when it's placed: Pleasant (the loop
// router's taste: parks, quiet streets, paths), Shortest, or Freehand (a
// straight line), with Minimise climb on or off. Changing them sets the
// next leg; tapping their heading (Next leg / Last leg, 2026-11-22) makes
// them re-route the last leg instead, to compare, but nothing older ever
// changes. Tapping the start closes the route into a loop:
// only the start marker shows there, and tapping on carries on from it.
// Routes may go over themselves as often as wanted (laps, out and back);
// each pass gets its own lane on the map (js/lanes.js). Points can be
// dragged somewhere else (2026-11-26, the user: A to B moves its own
// points; the other modes will go to the Edit mode for it), and their legs
// are routed again as they were (see "moving a point"). A tap on a leg (a
// click or right-click on laptops) offers adding a point there, selecting
// the leg, to change its routing, or routing to it; a tap on a point (or
// holding it and letting go without moving) offers removing it or routing
// to it (see "the map menus"). Holding is only for moving points.
//
// Each leg is asked of the leg service (LEGS_BASE/leg, the backend's
// leg.go) on its own, from the end of the route so far to the tap: it
// knows nothing of the legs before. Answers are kept, so going back and
// forth between routings asks the server once for each.
// Routed points sit on a path or street (the server moves them onto the
// nearest one, and the start with them); after a Freehand leg the next
// routed leg starts with a straight join to the path. A tap that can't be
// routed places nothing and says why in the pink toast. Climb and descent are counted here over the whole route, from
// the legs' heights, the way the backend counts a loop's (climbOf).
//
// Like every mode it keeps to its own map source ("p2p") and markers, and
// hides loop mode's route while it's on screen. Page elements: .p2p in the
// deck (#p2p-*) and #p2p-hint, #p2p-distance in the top bar. Body classes
// (CSS reads them in this mode only): p2p-has-point, p2p-has-leg,
// p2p-has-route (the route's part of the panel, as it grows and shrinks),
// p2p-can-undo, p2p-can-redo, p2p-info-open; edit-empty (Edit
// with nothing in it). The Edit mode is a second copy, sharing all of
// these (see "Edit").

import { MAX_SAVED_M } from "./account.js";
import { LEGS_BASE } from "./api.js";
import { comesBack, keptIndices, lineLength, M_LAT, metresPerPixel, mLon, pointAlong, segLength } from "./geometry.js";
import { pointKey, routeFeatures, routePieces, samePoint } from "./lanes.js";
import { boundsOf, fitZoom, frameOnMap, setSourceVisible, shrinkMarkers, syncMarkerSize } from "./map.js";
import { createSmoother } from "./panel.js";
import { createLongPress, createPointDrag } from "./pointdrag.js";
import { climbOf, heightsAt, renderProfile, SCISSORS, shrinkProfile, smoothHeights } from "./profile.js";
import { whyNotHere } from "./spot.js";
import { attachSurfaceHelp, renderSurface, runsOf, surfaceAlong, totalsOf } from "./surface.js";
import { heightsAlong } from "./routeinfo.js";
import { $, fitCard, hideToast, toast } from "./ui.js";

const EMPTY = { type: "FeatureCollection", features: [] };
const body = document.body;
const half = (z) => Math.round(z * 2) / 2;
const km = (m) => (m / 1000).toFixed(1);
const SNAP_WAYPOINT_PX = 22; // a tap this close to a waypoint lands on it
const SNAP_LAST_PX = 6; // but on the last one only this close: a second tap on the same spot
const SNAP_ROUTE_PX = 12; // and this close to the route, on the route
const LAP_NEAR_M = 5; // the route ends on an earlier pass when it's this close to it
const LAP_MIN_M = 50; // and the lap since then is at least this long
// A routed leg that ends this near where it set off, though the tap was
// further, got nowhere: no path comes nearer the tap (see tapAt).
const NOWHERE_M = 10;
// A routed tap (and a Pleasant or Shortest start) must land on a way the
// server can route on, give or take a fingertip on the map (the user,
// 2026-11-21): otherwise a tap on a private road, or a trunk road with
// nowhere to walk, would jump to some other path nearby. In metres, kept
// between 15 and 300 (as the server keeps it).
const TAP_PX = 24;
const PROFILE_POINTS = 600; // at most this many heights in the profile
const HEIGHT_STEP_M = 5; // the route's heights are worked on this far apart, as the backend's
// A leg is at most this long in a straight line, so the server doesn't load
// the map across half a country for one tap: 100 km takes it a second or
// more, and most of a gigabyte (20 km until 2026-12-23, when the user asked
// how far it could go). Longer routes are fine: place points on the way. The
// server refuses longer legs too (its LegMaxM).
const MAX_LEG_M = 100000;
// A point being placed or moved, or a leg re-routed, that has waited this
// long for the leg service says so in the toast (2026-12-14): out of
// signal a request can hang for minutes.
const WAIT_NOTE_MS = 10000;

/**
 * createP2PMode(map, mapReady, opts) wires up the A to B panel and returns
 * { enter, leave, canFocus, focus } for js/modes.js.
 *   addP2PLayers(map): adds the layers that draw source "p2p" (pieces from
 *     js/lanes.js, with their widths and offsets as properties)
 *   favourites: { toggle(route), has(route), onChange(fn) } from accounts
 *   exportRoute(route): opens the export dialog (js/export.js)
 *   exportCut({ whole, pieces }): the export sheet for a route with cuts
 *     (js/listexport.js openCut)
 *   padding(): {top, bottom, left, right}, px, to keep the route clear of
 *     the top bar, the panel and the buttons over the map
 *   room(): {left, top, right, bottom}, px in the map: the part of it not
 *     under the top bar, the panel or the buttons over it (a dragged point
 *     stays in it, js/pointdrag.js)
 *   mode: "p2p" (A to B, the default) or "edit" (2026-11-26): the Edit
 *     mode is a second copy of this one, with its own route, Undo and map
 *     layers (source: their source's name), sharing the panel, so only the
 *     copy on screen acts on it (see "Edit")
 *   routeOnScreen(from): Edit: { route, kind (loop, favourite, shared or
 *     art), number (the list's), name (a shared link's) } for the route on
 *     screen in mode from (loop, favourites, art), or null
 */
// A route on offer to Edit (opts.routeOnScreen: { route, kind, number,
// name }) as Edit's choice and the Edit button's question name it:
// "Loop #03", "Saved route #37", GPS art's shape ("Heart"), or a shared
// link's name as the top bar gives it ("Loop from Regent's Park").
export function offerName({ route: r, kind, number, name, list }) {
  // its own name, or its list's when one is open, with its number (2026-12-08)
  if (kind === "favourite") return r?.name ?? `${list ?? "Saved route"} #${number}`;
  if (kind === "shared") return name || "Shared route";
  if (kind === "art") return r.shape ? r.shape[0].toUpperCase() + r.shape.slice(1) : "GPS art";
  return `${comesBack(r?.raw) ? "Out and back" : "Loop"} #${number}`; // "Out and back #02" where no loop was found
}
// What editing does to the route on offer, said on Edit's choice and the
// Edit button's question (the user, 2026-12-13: editing a saved route in
// place, with nothing saying so, surprised them): a saved route is changed
// itself, as the edits are made; any other is left as it is, the edits
// making a new route that's lost unless saved or exported.
export const SAVED_FATE = "This is one of your saved routes. Your edits change it as you make them, with no separate Save. To keep the original too, edit a copy.";
export const UNSAVED_FATE = "Your edits make a new route and leave the original as it is. The new one isn't saved: save it or export it, or your changes will be lost when you close or reload the page.";
// Edit a copy's button while the copy is made in Saved (Edit's choice and
// the Edit button's question): busy with the spinner, as the export
// dialog's buttons are. label: its words at rest.
export function copyBusy(btn, on, label = "Edit a copy") {
  if (on) {
    btn.setAttribute("aria-busy", "true");
    btn.innerHTML = `<span class="spin" aria-hidden="true"></span>Making a copy…`;
  } else {
    btn.removeAttribute("aria-busy");
    btn.textContent = label;
  }
}
// What it is itself: a favourite or a shared link's route keeps its own
// kind (one saved before kinds were has none, and keeps none).
const ownKind = ({ route: r, kind }) => (kind === "favourite" || kind === "shared" ? r.kind ?? "unknown" : kind);

export function createP2PMode(map, mapReady, opts) {
  // points: the waypoints, [lon, lat]. Leg i runs from points[i] to
  // points[i + 1]: { routing, minimiseClimb, minimiseSoft, tap (the tap
  // that placed it, as routeLeg takes it, to route it again; null on a
  // lap's copies), points ([lon, lat], its line), elevation (heights evenly
  // spaced from its first point to its last, as the map has them, or null),
  // surface ([[i, j, ground]] spans by point, js/surface.js, or null where
  // not known) }. A leg joined from two
  // when the point between them was removed also has joined: true (its
  // line isn't routed end to end), mixed (its parts were routed different
  // ways: routed again, it's Shortest), startFree and freeEnd (whether its
  // first and last points are off the paths). presumed: its routing was
  // never chosen (a leg cut from a route opened in Edit: a loop, GPS art, a
  // GPX file, a shared link; or a mixed one): routed again as its routing
  // says (Shortest), but no chip is lit for it until one is picked (the
  // user, 2026-12-14: Shortest lit on a loop's leg wasn't true).
  // scope: what a change of routing changes, "next", "last" or "leg" (see
  // "the routing"); pick: the selected leg's index, while scope is "leg".
  // lap: { length, count } after Lap: how long that lap is and how many
  // times the route runs it now (the counter in Lap's arrow, 2026-11-23),
  // null after anything else
  // unchosen: the chips show a presumed leg's routing under Last leg or
  // Selected leg: none lit.
  // cuts: the spots (pointKey) of the points the route is cut at, to export
  // it in pieces (see "cuts"). Never changed in place, only replaced, as
  // Undo keeps earlier ones.
  const state = { points: [], legs: [], routing: "pleasant", minimiseClimb: false, minimiseSoft: false, unchosen: false, scope: "next", pick: null, lap: null, cuts: new Set() };
  const undos = []; // earlier { points, legs, session, lap, cuts, routing (a change of a leg's routing) }, newest last
  const redos = []; // the same, undone, for Redo, the last undone last
  // The route being made, from the first point until Clear: once hearted,
  // it is that favourite, saved as it changes (link: the favourite's id).
  // Undo after Clear brings back the route and its link with it.
  let session = { link: null };
  let queue = Promise.resolve(); // taps are routed one at a time, in order
  let taps = 0; // taps made, to number them
  const waiting = []; // the numbers of taps not placed yet, oldest first
  const dropped = new Set(); // ones Undo or Clear took back before they were
  // The point a tap is placing while its leg (for the first point, its
  // spot on a path) is worked out: { id, spot, note }, drawn where it was
  // tapped, pale and pulsing (the user, 2026-12-14: out of signal on a
  // train, taps showed nothing, then all came at once). null otherwise.
  let placing = null;
  let route = null; // the whole route as one (whole()), for the profile, export and favourites
  let routeBounds = null; // its bounds
  let pieces = []; // the route split for drawing (js/lanes.js)
  let markers = [];
  let pointMarker = null; // where you are on the profile, on the map
  // While a point is dragged, and from letting go until its legs are in:
  // { points, legs (the route as it was), moving (the indices of the points
  // that move: it, and its copies a Lap made), touched (the indices of the
  // legs to or from them), ends (the other ends of those legs, as
  // { at, before }: before if it's the leg's start), spot (where it is
  // now), far (metres to the furthest end, and before: whether that one's
  // the leg's start), over (further than a leg can be), id (in the queue,
  // once let go), unfold (holding it shut Route info, to open again
  // after), view (the map's centre and zoom when it was taken, to go back
  // to with it) } (see "moving a point")
  let held = null;
  let heldMarker = null; // its marker
  let heldRuns = []; // the route without the legs being moved, as runs of pieces, drawn meanwhile
  let shownKey = null; // the half zoom the line on screen was smoothed for
  // The last leg was selected from its menu (Select this leg), which makes
  // it Last leg: a tap on the map unselects it, as a selected leg
  // (2026-12-07). Not Last leg from the heading, where a tap places a point.
  let selectedLast = false;
  const legSelected = () => state.scope === "leg" || (state.scope === "last" && selectedLast);

  const MODE = opts.mode ?? "p2p", EDIT = MODE === "edit";
  const SRC = opts.source ?? "p2p", DRAG = `${SRC}-drag`; // its map sources
  const mine = () => body.dataset.mode === MODE;
  // The panel's controls are shared with the other copy (A to B and Edit),
  // so only the one on screen acts on them.
  const own = (fn) => (...a) => (mine() ? fn(...a) : undefined);
  const ready = mapReady.then(() => {
    map.addSource(SRC, { type: "geojson", data: EMPTY });
    map.addSource(DRAG, { type: "geojson", data: EMPTY }); // the dashed line to a dragged point
    opts.addP2PLayers(map);
  });

  // ----- the leg service -----
  // POSTs to it as text/plain, so the browser doesn't ask the server first
  // (CORS), and resolves to its JSON answer. Fails with err.reason as the
  // server gives it (too_far, no_path_near with err.end, no_route, no_map,
  // same_point), or "offline".
  async function ask(path, body) {
    let res, data;
    try {
      res = await fetch(`${LEGS_BASE}${path}`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body) });
      data = await res.json();
    } catch (err) {
      throw Object.assign(new Error("no answer"), { reason: "offline", cause: err });
    }
    if (!res.ok) throw Object.assign(new Error(data?.error ?? res.status), { reason: data?.reason ?? "offline", end: data?.end });
    return data;
  }
  // How near a way a tap at ll must land, in metres (TAP_PX).
  const reachAt = (ll) => Math.round(Math.min(300, Math.max(15, TAP_PX * metresPerPixel(map.getZoom(), ll[1]))));

  // Answers from /leg by request, newest last, and its refusals (not "no
  // answer"): a change of routing re-routes the last leg, so going back to
  // one already seen shows at once and asks nothing.
  const answers = new Map();
  const KEEP_ANSWERS = 100;
  const SETTLED = new Set(["too_far", "no_path_near", "no_route", "no_map", "same_point"]); // the same every time
  async function askLeg(req) {
    const key = JSON.stringify(req);
    let got = answers.get(key);
    if (!got) {
      try {
        got = { data: await ask("/leg", req) };
      } catch (err) {
        if (!SETTLED.has(err.reason)) throw err;
        got = { err };
      }
    }
    answers.delete(key);
    answers.set(key, got);
    if (answers.size > KEEP_ANSWERS) answers.delete(answers.keys().next().value);
    if (got.err) throw got.err;
    return got.data;
  }

  // One leg, for a tap { from, to, join, reach }. join: from stays where
  // it is, off the paths (after a Freehand leg, or a start placed with
  // Freehand), and the leg starts with a straight line to the nearest one.
  // reach: how near a way to must be (reachAt, at the zoom of the tap).
  // A Freehand leg asks nothing first (the user, 2026-12-14: with no
  // signal you can go on tapping): its straight line at once, its heights
  // and ground filled in when they come (heightsFor).
  async function routeLeg(tap, { routing, minimiseClimb, minimiseSoft }) {
    const { from, to, join, reach } = tap;
    const leg = { routing, minimiseClimb, minimiseSoft, tap, points: [from, to], elevation: null, surface: null };
    if (routing === "freehand") {
      heightsFor(from, to, join, reach);
      return leg;
    }
    const data = await askLeg({ from: [from[1], from[0]], to: [to[1], to[0]], routing, minimiseClimb, minimiseSoft: !!minimiseSoft, join, reach });
    return {
      ...leg,
      points: data.path.map(([lat, lon]) => [lon, lat]),
      elevation: data.elevation?.length > 1 ? data.elevation : null,
      surface: data.surface?.spans?.length ? data.surface.spans : null,
    };
  }
  // The leg for a tap, routed as settings say, or why there's none:
  // { leg }, or { refused, detail } with a reason as the server gives it.
  async function legFor(tap, settings) {
    const far = segLength(tap.from, tap.to);
    let leg;
    try {
      leg = await routeLeg(tap, settings);
    } catch (err) {
      if (!err.reason) throw err;
      // The nearest spot on a path to the tap is where the route already
      // ends (a tap out past the end of a path, say): say so, unless the
      // tap was as good as on it.
      return { refused: err.reason === "same_point" && far > NOWHERE_M ? "no_nearer" : err.reason, detail: { ...err, at: tap.to } };
    }
    // the same, when the nearest spot is only a step along
    if (settings.routing !== "freehand" && far > 2 * NOWHERE_M && lineLength(leg.points) < NOWHERE_M) return { refused: "no_nearer", detail: {} };
    return { leg };
  }
  // ----- Freehand heights, filled in -----
  // A Freehand leg's heights and ground (the server's answer for it is the
  // same straight line, with them) are asked for once it's drawn, and
  // filled in wherever the leg still is: on screen, in Undo and Redo, in a
  // selected leg's other routings. Not while a point is being placed or
  // moved (a route changed under it would put it back): after. One that
  // got no answer (no signal) is asked again with the next Freehand leg,
  // or when the browser says it's online again. Not an Undo step.
  const heightsDue = new Map(); // by request: { req, from, to, asking, tried }
  const heightsIn = []; // answers to fill in: { from, to, elevation, surface }
  let fillLater = 0;
  function heightsFor(from, to, join, reach) {
    const req = { from: [from[1], from[0]], to: [to[1], to[0]], routing: "freehand", minimiseClimb: false, minimiseSoft: false, join, reach };
    const key = JSON.stringify(req);
    if (!heightsDue.has(key)) heightsDue.set(key, { req, from, to, asking: false, tried: false });
    askHeights();
  }
  function askHeights() {
    for (const [key, due] of heightsDue) {
      if (due.asking) continue;
      // asked again: not if it's gone from the route meanwhile (the first time it isn't on it yet)
      if (due.tried && !bareLegs().some((l) => filled(l, due))) { heightsDue.delete(key); continue; }
      due.asking = due.tried = true;
      askLeg(due.req).then((data) => {
        heightsDue.delete(key);
        heightsIn.push({ from: due.from, to: due.to, elevation: data.elevation?.length > 1 ? data.elevation : null, surface: data.surface?.spans?.length ? data.surface.spans : null });
        fillHeights();
      }, (err) => {
        if (SETTLED.has(err.reason)) heightsDue.delete(key); // never coming
        else due.asking = false;
      });
    }
  }
  addEventListener("online", askHeights);
  // Every leg there is to fill in, wherever it is.
  const bareLegs = () => [state.legs, ...undos.map((e) => e.legs), ...redos.map((e) => e.legs), [...pickLegs.values()]].flat();
  // Leg l with heights h filled in (its line either way round: Reverse), or null if it isn't that bare Freehand leg.
  function filled(l, h) {
    if (l.routing !== "freehand" || l.elevation || l.surface || l.points.length !== 2) return null;
    if (samePoint(l.points[0], h.from) && samePoint(l.points[1], h.to)) return { ...l, elevation: h.elevation, surface: h.surface };
    if (samePoint(l.points[0], h.to) && samePoint(l.points[1], h.from)) return { ...l, elevation: h.elevation && [...h.elevation].reverse(), surface: h.surface };
    return null;
  }
  function fillHeights() {
    clearTimeout(fillLater);
    if (!heightsIn.length) return;
    if (held || waiting.length) return void (fillLater = setTimeout(fillHeights, 300));
    const ins = heightsIn.splice(0);
    const one = (l) => ins.reduce((got, h) => got ?? filled(l, h), null);
    const fill = (legs) => (legs.some(one) ? legs.map((l) => one(l) ?? l) : legs);
    const before = state.legs;
    state.legs = fill(state.legs);
    for (const e of [...undos, ...redos]) e.legs = fill(e.legs);
    for (const [k, l] of pickLegs) pickLegs.set(k, one(l) ?? l);
    if (state.legs !== before) render(); // saved too, if it's a saved route
  }

  // Where a Pleasant or Shortest route can start near a tap: on the nearest
  // way it can route on, within TAP_PX, so a start can't go where no leg
  // could set off (the sea, a private road). Fails as ask does. The server
  // fetches the map round it meanwhile, for the first leg.
  async function startAt(ll) {
    const { point: [lat, lon] } = await ask("/leg/snap", { at: [ll[1], ll[0]], reach: reachAt(ll) });
    return [lon, lat];
  }
  // Wakes the leg service.
  function warm() {
    fetch(`${LEGS_BASE}/leg/warm`).catch(() => {});
  }
  // Starts placed with Freehand, which stay where they were put: the first
  // routed leg joins them to the paths rather than moving them.
  const placedFree = new WeakSet();

  // ----- placing points -----
  // One point at a time (the user, 2026-12-14): while a point is being
  // placed, or one moved, a tap does nothing, so taps can't pile up out of
  // signal and land all at once when it's back, and each leg can be looked
  // at before the next. A Pleasant or Shortest point shows where it was
  // tapped (placing), pale and pulsing, until its leg is in, or refused (a
  // private road, say: it goes, and the toast says why); no dashed line,
  // which flickered before a quick answer (the user, 2026-12-14). Waiting
  // long, the toast says so; Undo takes it back. A
  // Freehand point asks nothing first (routeLeg), so with no signal at all
  // you can go on tapping.
  function tapAt(ll) {
    if (waiting.length || held) return;
    const id = ++taps;
    waiting.push(id);
    // as chosen when tapped for the next leg (kept aside while a leg is selected, or a presumed last leg shown)
    const { routing, minimiseClimb, minimiseSoft } = nextChoice ?? state;
    const last = state.points.at(-1);
    if (routing !== "freehand" && (!last || (!samePoint(last, ll) && segLength(last, ll) <= MAX_LEG_M))) {
      placing = { id, spot: ll, note: waitNote("Still waiting for a connection to place that point. Undo takes it back.") };
      placeMarkers();
      syncUndo();
    }
    queue = queue.then(async () => {
      if (dropped.has(id)) return;
      if (!state.points.length) {
        if (routing === "freehand") {
          placedFree.add(ll);
          return commit([ll], []);
        }
        let start;
        try {
          start = await startAt(ll);
        } catch (err) {
          if (!dropped.has(id)) refuse(err.reason, { end: "start", at: ll });
          return;
        }
        if (dropped.has(id)) return;
        placed(id);
        commit([start], []);
        return;
      }
      const from = state.points.at(-1);
      if (samePoint(from, ll)) return; // no leg to nowhere
      const far = segLength(from, ll);
      if (far > MAX_LEG_M) return refuse("too_far", { far });
      const join = state.legs.length ? endFree(state.legs.at(-1)) : placedFree.has(state.points[0]);
      const got = await legFor({ from, to: ll, join, reach: reachAt(ll) }, { routing, minimiseClimb, minimiseSoft });
      if (dropped.has(id)) return;
      if (got.refused) return refuse(got.refused, got.detail);
      const { leg } = got;
      // the first routed leg moves the start onto the path it sets off along
      const points = state.legs.length ? state.points : [leg.points[0]];
      placed(id);
      commit([...points, leg.points.at(-1)], [...state.legs, leg]);
    }).finally(() => {
      waiting.splice(waiting.indexOf(id), 1);
      dropped.delete(id);
      unplace(id);
    }).catch((err) => {
      console.error(err);
      toast("Couldn't add that point. Try again?");
    });
  }
  // The point being placed is in (the route about to be drawn with it):
  // no longer drawn on its own, and the toast saying it's waiting goes.
  function placed(id) {
    if (placing?.id !== id) return;
    placing.note(true);
    placing = null;
  }
  // It's gone without being placed (refused, taken back): drawn no more.
  // quiet: nothing else is said, so the waiting note goes too.
  function unplace(id, quiet = false) {
    if (placing?.id !== id) return;
    placing.note(quiet);
    placing = null;
    placeMarkers();
    syncUndo();
  }
  // Says msg in the toast if what's waiting on the leg service still is
  // after WAIT_NOTE_MS. Returns done(quiet): stops it, and with quiet takes
  // the note away if it's still showing (not replaced by another message).
  function waitNote(msg) {
    let shown = false;
    const timer = setTimeout(() => {
      if (!mine()) return;
      shown = true;
      toast(msg, 9000);
    }, WAIT_NOTE_MS);
    return (quiet) => {
      clearTimeout(timer);
      if (quiet && shown && $("toast")?.textContent === msg) hideToast();
      shown = false;
    };
  }
  // ----- laps -----
  // Where the route ends on a spot it came through before (a tap on a
  // waypoint or on the line), Lap adds the lap since then again: from
  // that earlier pass, the same way round, back to here (the user,
  // 2026-11-21). Copied from the legs, so no asking the server.

  // The earlier pass the route's end is on: walking back from the end,
  // past the way in, the first stretch that comes back within LAP_NEAR_M
  // of it (the most recent pass, so the shortest lap). { leg, seg, t,
  // from }: the leg, the segment of its points and how far along it
  // (0-1), and metres from the start; null if there's none.
  function lapAt() {
    const { legs, points } = state;
    if (!legs.length) return null;
    const end = points.at(-1), mx = mLon(end[1]);
    const xy = ([lon, lat]) => [(lon - end[0]) * mx, (lat - end[1]) * M_LAT];
    let start = legs.reduce((sum, leg) => sum + lineLength(leg.points), 0); // where the leg being walked starts
    let left = false, best = null;
    for (let i = legs.length - 1; i >= 0; i--) {
      const pts = legs[i].points;
      start -= lineLength(pts);
      for (let j = pts.length - 2; j >= 0; j--) {
        const [ax, ay] = xy(pts[j]), [bx, by] = xy(pts[j + 1]), dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(ax + t * dx, ay + t * dy);
        if (d > LAP_NEAR_M) {
          if (best) return best; // past the nearest point of that pass
          left = true;
        } else if (left && (!best || d < best.d)) {
          best = { leg: i, seg: j, t, d, from: start + lineLength(pts.slice(0, j + 1)) + t * segLength(pts[j], pts[j + 1]) };
        }
      }
    }
    return best;
  }
  // The lap as legs: the leg the earlier pass is on, from there to its
  // end (starting exactly here), then copies of every leg after it. No
  // tap: a change of routing after a Lap is for the next leg only (the
  // user, 2026-11-22), so the lap stays a true copy.
  function lapLegs(lap) {
    const { legs, points } = state;
    const leg = legs[lap.leg], pts = leg.points;
    const rest = [points.at(-1), ...pts.slice(lap.seg + 1)];
    const out = lineLength(rest) > 1 ? [{ ...leg, tap: null, points: rest, elevation: cutHeights(leg, lap), surface: cutSpans(leg.surface, lap.seg) }] : [];
    return [...out, ...legs.slice(lap.leg + 1).map((l) => ({ ...l, tap: null }))];
  }
  // The heights from the pass to the leg's end, evenly spaced over that
  // part as a leg's are over the whole of it.
  function cutHeights({ points: pts, elevation: hs }, { seg, t }) {
    if (!hs) return null;
    const length = lineLength(pts), d0 = lineLength(pts.slice(0, seg + 1)) + t * segLength(pts[seg], pts[seg + 1]);
    return sliceHeights(hs, length, d0, length);
  }
  // A leg's heights hs (evenly spaced over its length) from d0 to d1 metres
  // along it, evenly spaced over that part.
  function sliceHeights(hs, length, d0, d1) {
    const n = Math.max(2, Math.round((d1 - d0) / HEIGHT_STEP_M) + 1);
    return Array.from({ length: n }, (_, k) => {
      const f = ((d0 + (k / (n - 1)) * (d1 - d0)) / (length || 1)) * (hs.length - 1);
      const i = Math.min(Math.floor(f), hs.length - 2);
      return hs[i] + (f - i) * (hs[i + 1] - hs[i]);
    });
  }
  // Uncertain stretches ([from, to] point indices) after point seg, for
  // the leg's points from seg on, the first being here.
  // A leg's surface spans from segment seg on (null stays null).
  const cutSpans = (spans, seg) => spans && spans
    .filter(([, e]) => e > seg)
    .map(([s, e, g]) => [Math.max(0, s - seg), e - seg, g]);

  // Lap goes in the queue with the taps, so it comes after any still
  // being routed, and Undo can take it back before it's placed.
  function addLap() {
    const id = ++taps;
    waiting.push(id);
    queue = queue.then(() => {
      const lap = dropped.has(id) ? null : lapAt();
      if (!lap) return;
      const legs = lapLegs(lap);
      // the same lap again counts on; any other starts at 2 (once round, then this)
      const length = route.distance - lap.from;
      const count = state.lap && Math.abs(state.lap.length - length) < 1 ? state.lap.count + 1 : 2;
      // Begun from a tap that landed on a point, the lap starts and ends on
      // that point itself, not the tap's own on the same spot, so the lap's
      // first point is one point on every lap, moved and removed with its
      // copies (2026-11-26: removing it left the earlier one behind).
      const end = state.points.at(-1);
      const on = state.points.slice(0, -1).findLast((q) => segLength(q, end) < 1) ?? end;
      // (by place: a lap's legs still end on the tap's own point inside)
      const ends = legs.map((l) => (segLength(l.points.at(-1), end) < 1 ? on : l.points.at(-1)));
      commit([...state.points.slice(0, -1), on, ...ends], [...state.legs, ...legs], session, { length, count });
    }).finally(() => {
      waiting.splice(waiting.indexOf(id), 1);
      dropped.delete(id);
    }).catch((err) => {
      console.error(err);
      toast("Couldn't add the lap. Try again?");
    });
  }

  // ----- reversing -----
  // The route the other way round (the user, 2026-11-26; the button beside
  // the chart's climb and descent, which swap): the same line run back,
  // nothing routed again, so each leg keeps its routing; the finish
  // becomes the start (a loop keeps its start). A Lap's copies stay copies.
  // In the queue with taps, so it comes after any still on their way; an
  // Undo step.
  function reverseRoute() {
    const id = ++taps;
    waiting.push(id);
    queue = queue.then(() => {
      if (dropped.has(id) || !state.legs.length) return;
      const { points, legs } = state, n = points.length;
      const flipped = new Map(); // a line → it the other way, once each (so copies share it)
      const flip = (arr) => {
        if (!arr) return arr;
        if (!flipped.has(arr)) flipped.set(arr, [...arr].reverse());
        return flipped.get(arr);
      };
      const pts = [...points].reverse();
      const back = [...legs].reverse().map((l, k) => {
        const m = l.points.length - 1, from = pts[k], to = pts[k + 1];
        const out = { ...l, points: flip(l.points), elevation: flip(l.elevation), surface: l.surface && l.surface.map(([s, e, g]) => [m - e, m - s, g]).reverse() };
        if (l.joined) Object.assign(out, { startFree: l.freeEnd, freeEnd: l.startFree });
        // a re-route as Last leg goes as a tap's would: from its new start, off the paths if its old end was
        out.tap = l.tap ? { from, to, join: endFree(l), reach: reachAt(to) } : null;
        return out;
      });
      if (endFree(legs.at(-1))) placedFree.add(pts[0]); // the new start stays off the paths, as it was put
      commit(pts, back);
    }).finally(() => {
      waiting.splice(waiting.indexOf(id), 1);
      dropped.delete(id);
    }).catch((err) => {
      console.error(err);
      toast("Couldn't reverse the route. Try again?");
    });
  }

  // Every change goes through here, so Undo can take it back. next: the
  // session it starts (Clear), the route before it saved first. lap: as
  // state.lap, for a Lap. cuts: where it's cut, if that changed; a new
  // session starts with none.
  function commit(points, legs, next = session, lap = null, cuts = state.cuts) {
    if (next !== session) flushSave();
    record();
    state.points = points;
    state.legs = legs;
    state.lap = lap;
    state.cuts = next === session ? cutsOn(points, cuts) : new Set();
    resetScope(); // a point placed or moved, a lap or Clear ends Last leg or a selected leg
    session = next;
    render();
  }
  // The route as it is, for Undo to go back to. routing: what changes now
  // is a leg's routing, under Last leg or Selected leg. A new change leaves
  // nothing to redo.
  const snapshot = (routing) => ({ points: state.points, legs: state.legs, session, lap: state.lap, cuts: state.cuts, routing });
  function record(routing = false) {
    undos.push(snapshot(routing));
    redos.length = 0;
  }
  // A tap still waiting to be placed goes first, as if it never was. A
  // change of a leg's routing is an Undo step too (the user, 2026-11-26;
  // until then Undo only took points away, and passed over a re-route to
  // the step before it): undoing one stays under Last leg or Selected leg,
  // showing the routing it had. Anything else goes back to Next leg. Undo
  // drops a re-route still on its way.
  function undo() {
    choiceGen++;
    const pending = waiting.filter((id) => !dropped.has(id));
    if (pending.length) {
      resetScope();
      const id = pending.at(-1);
      dropped.add(id);
      if (held?.id === id) { // a point let go: back where it was
        held.note?.(true);
        letGo(true);
        return render();
      }
      unplace(id, true);
      renderScope();
      return drawLine();
    }
    const last = undos.pop();
    if (!last) return resetScope();
    redos.push(snapshot(last.routing));
    restore(last);
  }
  // Redo (2026-11-26, the user): brings back what Undo took, newest
  // first, until something new is done. Not while a tap is on its way.
  function redo() {
    choiceGen++;
    if (waiting.some((id) => !dropped.has(id))) return;
    const next = redos.pop();
    if (!next) return;
    undos.push(snapshot(next.routing));
    restore(next);
  }
  // Puts back a route kept for Undo or Redo: a change of routing stays
  // under Last leg or Selected leg, showing its routing; anything else goes
  // back to Next leg.
  function restore(step) {
    if (step.session !== session) flushSave();
    // only a cut differs: the route itself is as it was, so isn't saved
    const save = step.session !== session || step.points !== state.points || step.legs !== state.legs;
    state.points = step.points;
    state.legs = step.legs;
    state.lap = step.lap;
    state.cuts = step.cuts;
    session = step.session;
    if (!step.routing || state.scope === "next") resetScope();
    else if (state.scope === "last") followLast();
    else followPick();
    render({ save });
  }
  // Clear empties the route and starts a new one, not saved until hearted;
  // Undo brings the old one back.
  function clear() {
    for (const id of waiting) dropped.add(id);
    if (placing) unplace(placing.id, true);
    if (state.points.length) commit([], [], { link: null });
  }

  // Where a tap lands: on a waypoint if it's close to one (the start first,
  // so tapping it closes the route), else on the route if it's close to it
  // (so a leg can go back over it exactly), else where it was.
  // The last point only takes a tap right on it (a second tap on the same
  // spot, ignored): 22 px is near 100 m at A to B's usual zoom, and a tap
  // that far out is meant as the next point (the user, 2026-11-21).
  const snap = (e) => snapAt(e.point, [e.lngLat.lng, e.lngLat.lat]);
  // p: px on the map, ll: [lon, lat] there. moving (held): a point is
  // being dragged there, so its old spot and its legs are no targets, and
  // nor are their other ends (a leg to one would be no leg); otherwise as a
  // tap.
  function snapAt(p, ll, moving = null) {
    const near = (q) => Math.hypot(q.x - p.x, q.y - p.y);
    const last = state.points.at(-1);
    let best = null, bestD = SNAP_WAYPOINT_PX;
    state.points.forEach((q, i) => {
      if (moving && (moving.moving.has(i) || moving.ends.some((e) => samePoint(e.at, q)))) return;
      const isLast = !moving && samePoint(q, last);
      const d = near(map.project(q)) - (i === 0 && !isLast ? 4 : 0);
      if (d < (isLast ? Math.min(bestD, SNAP_LAST_PX) : bestD)) { best = q; bestD = d; }
    });
    if (best) return best;
    const lines = !route ? [] : moving ? state.legs.filter((_, k) => !moving.touched.has(k)).map((l) => l.points) : [route.raw];
    let onLine = null, lineD = SNAP_ROUTE_PX;
    for (const raw of lines) {
      const px = raw.map((q) => map.project(q));
      for (let i = 1; i < px.length; i++) {
        const a = px[i - 1], b = px[i], dx = b.x - a.x, dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
        if (d < lineD) {
          lineD = d;
          const [la, lb] = [raw[i - 1], raw[i]];
          onLine = [la[0] + t * (lb[0] - la[0]), la[1] + t * (lb[1] - la[1])];
        }
      }
    }
    return onLine ?? ll;
  }
  // A tap on a point or on the route opens its menu (the user, 2026-11-30:
  // in Edit, tapping the stretch to avoid added a leg from the finish back
  // to it); Route here there does what the tap did. Elsewhere a tap routes
  // the next leg. While a point is still being placed or moved, a tap does
  // nothing (tapAt).
  map.on("click", (e) => {
    if (!mine()) return;
    if (tapClosedMenu) return void (tapClosedMenu = false); // it only closed a menu
    // With a leg selected, a tap anywhere on the map only unselects it,
    // back to Next leg (the user, 2026-12-07: it used to place a point,
    // routed with the next leg's routing, so there was no plain way out).
    // The last leg selected from its menu too (it's Last leg then).
    if (legSelected()) return toScope("next");
    const mouse = e.originalEvent?.pointerType === "mouse";
    if (!waiting.length && !held) {
      const j = pointAt(e.point);
      if (j != null) return openPointMenu(j, mouse);
      const hit = legAt(e.point, SNAP_ROUTE_PX);
      if (hit) return openLegMenu(hit, mouse);
    }
    tapAt(snap(e));
  });

  // ----- moving a point -----
  // Any point can be dragged (the user, 2026-11-26; UI.md "Moving a
  // point"): press and hold it on a touch screen, or drag it with the
  // mouse (a tap is still a tap, and a swipe pans the map). Meanwhile its
  // legs are gone and faint dashed straight lines to their other ends stand
  // in for them, each turning amber past the 100 km a leg can be (with the
  // toast saying so). Let go, it lands as a tap would (snapAt) and its legs
  // are routed again, each the way it was (Pleasant, Shortest or Freehand,
  // and Minimise climb: moving a point changes where its legs go, never
  // how). Points on the same spot are separate (a figure of eight, a tap on
  // an earlier point): the one on top moves, the most recent. But a Lap's
  // copies move with it, so laps stay laps, and where the route closes on
  // its start the start and the finish move together, so it stays closed.
  // Where a tap would be refused, the toast says why and the point springs
  // back, and the map with it, to where it was when the point was taken
  // (the user, 2026-11-26: dragged past the limit, the route was left off
  // screen). Undo puts it back. On phones Route info shuts while the point
  // is held, for more map to drag it over (the user, 2026-11-26), and opens
  // again once it has landed or gone back, unless it was shut already.
  const drag = createPointDrag(map, {
    pick: (node) => (mine() && !held && !waiting.length ? node.closest?.(".wp-drag") ?? null : null),
    room: opts.room,
    grab: (el, on) => { if (on) closeMenu(); el.classList.toggle("wp-held", on); },
    start: holdPoint,
    move: moveHeld,
    end: dropHeld,
    menu: (el, mouse) => openPointMenu(Number(el.dataset.at), mouse),
  });
  // The points that move with point j: it, its Lap copies (which are the
  // same point), and where the route closes on its start, the start and
  // the finish. With the legs to or from them, and those legs' other ends
  // (as { at, before }: before if it's the leg's start), once each.
  // Never more than one end either side (the user, 2026-11-26: three
  // dashed lines to one point never looks right): a Lap begun partway
  // along a leg starts with the rest of that leg, so the point at its end
  // has two points before it, the leg's start and where the Lap began.
  // Then it moves alone (closed: the start and the finish alone). all:
  // every copy whatever its neighbours (removing draws no lines: 2026-11-26,
  // the user found a lap's first point, with the way in as well as the
  // lap's either side, came off only one lap).
  function movingWith(j, all = false) {
    const pts = state.points, n = pts.length;
    const pair = n > 1 && samePoint(pts[n - 1], pts[0]) && (j === 0 || pts[j] === pts[n - 1]);
    const group = (same) => {
      const moving = new Set(pts.map((q, i) => (same(q, i) ? i : -1)).filter((i) => i >= 0));
      const touched = new Set(state.legs.map((_, k) => (moving.has(k) || moving.has(k + 1) ? k : -1)).filter((k) => k >= 0));
      const ends = [];
      for (const k of touched) {
        const before = moving.has(k + 1), at = before ? pts[k] : pts[k + 1];
        if (!ends.some((e) => e.before === before && segLength(e.at, at) < LAP_NEAR_M)) ends.push({ at, before });
      }
      return { moving, touched, ends };
    };
    const copies = group((q) => q === pts[j] || (pair && (q === pts[0] || q === pts[n - 1])));
    const oneEach = [true, false].every((side) => copies.ends.filter((e) => e.before === side).length <= 1);
    return all || oneEach ? copies : group((_, i) => i === j || (pair && (i === 0 || i === n - 1)));
  }
  // Is the start where it was put, off the paths (placed with Freehand, or
  // its first leg Freehand or joined to the paths)? Then it isn't moved
  // onto a path.
  const startFree = () => state.legs.length ? (state.legs[0].joined ? !!state.legs[0].startFree : state.legs[0].routing === "freehand") || !!state.legs[0].tap?.join : placedFree.has(state.points[0]);
  // Is a leg's last point off the paths (Freehand, or a joined leg whose last part was)?
  const endFree = (leg) => (leg.joined ? !!leg.freeEnd : leg.routing === "freehand");
  function holdPoint(el) {
    closeMenu();
    const { points, legs } = state;
    const j = Number(el.dataset.at);
    const { moving, touched, ends } = movingWith(j);
    // on a phone, Route info open shuts while the point is held, for more map
    const unfold = PHONE.matches && tabShown() && infoOpen();
    const view = { center: map.getCenter(), zoom: map.getZoom() };
    // whether the whole route was in view, or you'd zoomed in on a part
    const clear = routeClear();
    held = { points, legs, j, moving, touched, ends, spot: points[j], far: 0, before: true, over: false, id: 0, unfold, view, clear };
    if (unfold) setInfo(false);
    // the route without its legs, in runs between them
    heldRuns = [];
    let run = [];
    legs.forEach((leg, k) => {
      if (!touched.has(k)) return run.push(leg);
      if (run.length) heldRuns.push(routePieces(run));
      run = [];
    });
    if (run.length) heldRuns.push(routePieces(run));
    placeMarkers();
    drawLine();
    drawHeld();
  }
  function moveHeld(ll, p) {
    if (!held || held.id) return;
    const spot = snapAt(p, ll, held);
    if (samePoint(spot, held.spot)) return;
    held.spot = spot;
    heldMarker?.setLngLat(spot);
    // past the 100 km a leg can be: amber, and the toast says so as it
    // crosses, its distance following the point, gone again back under
    let far = 0, before = true;
    for (const e of held.ends) {
      const d = segLength(e.at, spot);
      if (d > far) [far, before] = [d, e.before];
    }
    const over = far > MAX_LEG_M;
    if (over && (!held.over || Math.round(far / 1000) !== Math.round(held.far / 1000))) toast(tooFar(far, before), 60000);
    else if (!over && held.over) hideToast();
    Object.assign(held, { far, before, over });
    drawHeld();
  }
  const tooFar = (far, before) => `That's ${Math.round(far / 1000)} km from the point ${before ? "before" : "after"} it in a straight line, and legs go up to ${MAX_LEG_M / 1000} km, so routing stays quick. Bring it closer, or add points along the way.`;
  // ll: where it was let go, or null to put it back.
  function dropHeld(ll) {
    const was = held;
    if (!was || was.id) return;
    heldMarker?.getElement().classList.remove("wp-held");
    // put back, or too far: the route hasn't changed, so isn't saved
    if (!ll || state.points !== was.points || samePoint(was.spot, was.points[was.j])) {
      if (was.over) hideToast();
      letGo(true);
      return render({ save: false });
    }
    if (was.over) {
      letGo(true);
      const msg = tooFar(was.far, was.before);
      toast(msg, Math.min(9000, Math.max(4500, msg.length * 50)));
      return render({ save: false });
    }
    // In the queue with the taps, so Undo can take it back meanwhile;
    // the dashed lines stay until the legs are in.
    const id = was.id = ++taps;
    waiting.push(id);
    was.note = waitNote("Still waiting for a connection to route its legs. Undo puts the point back.");
    queue = queue.then(async () => {
      if (dropped.has(id) || held !== was) return;
      const got = await movePoint(was, was.spot);
      if (dropped.has(id) || held !== was) return;
      was.note(!got.refused);
      letGo(!!got.refused);
      if (got.refused) {
        if (got.mixed) toast(mixedRefused(got.refused, got.detail), 8000);
        else refuse(got.refused, { ...got.detail, drop: true }); // a drop, not a tap: says so
        return render({ save: false });
      }
      // a cut goes with its point
      const j = was.j, cuts = state.cuts.has(pointKey(was.points[j])) ? new Set(state.cuts).add(pointKey(got.points[j])) : state.cuts;
      commit(got.points, got.legs, session, null, cuts);
    }).finally(() => {
      waiting.splice(waiting.indexOf(id), 1);
      dropped.delete(id);
      was.note(false);
    }).catch((err) => {
      console.error(err);
      if (held === was) { letGo(true); render({ save: false }); }
      toast("Couldn't move that point. Try again?");
    });
  }
  // The point has landed or gone back (back): Route info opens again if
  // holding it shut it, and going back, the map eases back to where it
  // was (it was clear there already, panel and all). Otherwise, as it
  // opens: if the whole route was in view when the point was taken,
  // the map keeps it so (as opening it does); if you'd zoomed in on a part of
  // it, it only pans, if it must, so the point stays clear of the panel
  // (the user, 2026-11-30: a drop refused while zoomed in on a detail
  // zoomed out to the whole route).
  function letGo(back = false) {
    const was = held;
    held = null;
    if (!was) return;
    const v = was.view;
    const moved = back && mine() && (Math.abs(map.getZoom() - v.zoom) > 0.01 || map.project(v.center).dist(map.project(map.getCenter())) > 1);
    if (moved) map.easeTo({ center: v.center, zoom: v.zoom, duration: 450 });
    if (was.unfold) setInfo(true, moved ? false : was.clear ? {} : { panOnly: true, anchor: back ? was.points[was.j] : was.spot });
  }
  // The route with the held points at spot: { points, legs }, or why not,
  // { refused, detail }. Where the point lands is decided as a tap's is:
  // onto a way the server can route on, if a routed leg (Pleasant,
  // Shortest) comes into it or it's a start that sits on a path; else
  // where it was let go. Then each of its legs is asked again, the way it
  // was routed, all at once (a Lap's copies, the same leg, once), and
  // starts and ends exactly on its points.
  async function movePoint({ moving, touched }, spot) {
    const { points, legs } = state;
    const free = startFree();
    const onWay = [...moving].some((i) => (i === 0 ? !free : !endFree(legs[i - 1])));
    // a point of its own (spot may be another point it landed on, and the
    // same point is a Lap's copy)
    let at = [spot[0], spot[1]];
    if (onWay) {
      try {
        at = await startAt(spot);
      } catch (err) {
        return { refused: err.reason, detail: { end: moving.has(0) ? "start" : "to", at: spot } };
      }
    } else if (moving.has(0)) {
      placedFree.add(at); // stays off the paths (as tapAt's Freehand start)
    }
    const asked = new Map(), built = new Map(), next = [...legs];
    const jobs = [...touched].map(async (k) => {
      const leg = legs[k];
      const from = moving.has(k) ? at : points[k], to = moving.has(k + 1) ? at : points[k + 1];
      if (samePoint(from, to)) return { refused: "same_point" }; // no leg to nowhere: put back, nothing said
      // after a Freehand leg (or from a point left off the paths) a routed leg starts with a straight join
      const join = moving.has(k) ? !onWay : leg.tap ? leg.tap.join : k === 0 ? free : endFree(legs[k - 1]);
      const tap = { from, to, join, reach: reachAt(to) };
      const settings = { routing: leg.routing, minimiseClimb: leg.minimiseClimb, minimiseSoft: leg.minimiseSoft };
      const key = JSON.stringify([from, to, join, settings]);
      if (!asked.has(key)) asked.set(key, legFor(tap, settings));
      const got = await asked.get(key);
      if (got.refused) return leg.mixed ? { ...got, mixed: true } : got; // a mixed leg: say how to fix it
      // a Lap's copies keep sharing one line, so they stay copies
      if (!built.has(key)) built.set(key, [from, ...got.leg.points.slice(1, -1), to]);
      next[k] = { ...got.leg, points: built.get(key), tap: leg.tap ? got.leg.tap : null };
      return null;
    });
    const refused = (await Promise.all(jobs)).find(Boolean);
    if (refused) return refused;
    return { points: points.map((q, i) => (moving.has(i) ? at : q)), legs: next };
  }
  function drawHeld() {
    if (!mine()) return;
    ready.then(() => {
      map.getSource(DRAG).setData(!held ? EMPTY : {
        type: "FeatureCollection",
        features: held.ends.map((e) => ({
          type: "Feature", properties: { over: segLength(e.at, held.spot) > MAX_LEG_M },
          geometry: { type: "LineString", coordinates: e.before ? [e.at, held.spot] : [held.spot, e.at] },
        })),
      });
    });
  }

  // ----- the map menus -----
  // A tap on a leg (a click or right-click on laptops; a long press until
  // 2026-11-30) opens a small menu there (the user, 2026-11-26; UI.md "Map menu"): Add
  // a point here splits the leg in two on the spot, keeping its line and
  // routing (nothing is asked, the route doesn't change shape), and the
  // new point can be dragged at once; Select this leg makes it the
  // routing's scope (see "the routing"); Route here routes the next leg to
  // the spot, as a tap there did before. Legs over the same street: the
  // most recent. A Lap's copies of the leg (the same leg) go too: a point
  // on every lap, every lap lit up. Tapping elsewhere (just closing it),
  // Esc, or any change closes it.
  const LEG_PRESS_PX = 16; // a press this near a leg's line is on it
  const ICON_ADD = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="M12 8v8"/></svg>`;
  const ICON_LEG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>`;
  const ICON_HERE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>`;
  const ICON_REMOVE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 12h8"/></svg>`;
  const ICON_START = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>`;
  const ICON_CUT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SCISSORS}</svg>`;
  let menu = null; // { markers, card }
  let tapClosedMenu = false; // the touch or click now on the map closed the menu: it isn't a tap on the map
  // The leg a press at p (px on the map) is on: { k, seg, t, at }, its
  // index, the segment of its line and how far along it (0-1), and the
  // spot; null if none is within reach px. Where legs overlap, the most
  // recent (within 2 px of the nearest).
  function legAt(p, reach = LEG_PRESS_PX) {
    let best = null;
    state.legs.forEach((leg, k) => {
      const pts = leg.points, px = pts.map((q) => map.project(q));
      for (let i = 1; i < px.length; i++) {
        const a = px[i - 1], b = px[i], dx = b.x - a.x, dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
        if (d > reach) continue;
        if (best && !(d < best.d - 2 || (k > best.k && d <= best.d + 2) || (k === best.k && d < best.d))) continue;
        const [la, lb] = [pts[i - 1], pts[i]];
        best = { k, seg: i - 1, t, d, at: [la[0] + t * (lb[0] - la[0]), la[1] + t * (lb[1] - la[1])] };
      }
    });
    return best;
  }
  // A right-click on a leg opens its menu too (touch: a tap; holding the
  // line did until 2026-11-30, when holding became only for moving points).
  createLongPress(map, {
    hold: false,
    test: (p) => mine() && !held && !waiting.length && state.legs.length > 0 && !!legAt(p),
    press: (p, mouse) => {
      const hit = legAt(p);
      if (hit) openLegMenu(hit, mouse);
    },
  });
  // Route here: what a tap there did before it opened the menu, a leg from
  // the route's end to the spot (a point itself, so a Lap can follow).
  const ROUTE_HERE = (ll) => ({ icon: ICON_HERE, label: "Route here", run: () => tapAt(ll) });
  function openLegMenu(hit, mouse) {
    openMenu(hit.at, "This leg", [
      { icon: ICON_ADD, label: "Add a point here", run: () => addPointAt(hit) },
      { icon: ICON_LEG, label: "Select this leg", run: () => selectLeg(hit.k) },
      ...(isClosed() && state.legs.length > 1 ? [{ icon: ICON_REMOVE, label: "Remove this leg", run: () => removeLeg(hit.k) }] : []),
      ROUTE_HERE([hit.at[0], hit.at[1]]),
    ], { dot: true, mouse });
  }
  // A tap on a point, holding it and letting go without moving, or a
  // right-click: its menu, Remove this point (the user, 2026-11-26), Start
  // here on a loop's other points and Cut here on the ones partway along
  // (the user, 2026-12-23), and Route here unless it's where the route ends.
  function openPointMenu(j, mouse) {
    if (!(j < state.points.length)) return;
    const q = state.points[j];
    openMenu(q, "This point", [
      { icon: ICON_REMOVE, label: "Remove this point", run: () => removePoint(j) },
      ...(isClosed() && !samePoint(q, state.points[0]) ? [{ icon: ICON_START, label: "Start here", run: () => startFrom(j) }] : []),
      ...(state.cuts.has(pointKey(q)) ? [{ icon: ICON_CUT, label: "Remove the cut", run: () => toggleCut(q) }]
        : partway(state.points).some((p) => samePoint(p, q)) ? [{ icon: ICON_CUT, label: "Cut here", run: () => toggleCut(q) }] : []),
      ...(samePoint(q, state.points.at(-1)) ? [] : [ROUTE_HERE(q)]),
    ], { mouse });
  }
  // The point a tap at p (px on the map) is on: the one its marker stands
  // for (the most recent on that spot), within SNAP_WAYPOINT_PX, or for
  // the point the route ends on, only on its dot (a tap just past the
  // finish is meant as the next point; 2026-11-21); null if none.
  const END_DOT_PX = 10;
  function pointAt(p) {
    const end = state.points.at(-1);
    let best = null, bestD = Infinity;
    for (const m of markers) {
      const j = Number(m.getElement().dataset.at), q = state.points[j];
      if (!q) continue;
      const d = map.project(q).dist(p);
      if (d <= (samePoint(q, end) ? END_DOT_PX : SNAP_WAYPOINT_PX) && d < bestD) { best = j; bestD = d; }
    }
    return best;
  }
  // A menu at at ([lon, lat]) with items { icon, label, run }. dot: mark
  // the spot (a leg's; a point is its own mark). mouse: opened by a
  // right-click, so the keyboard can go on from its first item.
  function openMenu(at, name, items, { dot = false, mouse = false } = {}) {
    closeMenu();
    const card = document.createElement("div");
    card.className = "map-menu";
    card.setAttribute("role", "menu");
    card.setAttribute("aria-label", name);
    card.innerHTML = items.map((it, i) => `<button type="button" role="menuitem" data-i="${i}">${it.icon}${it.label}</button>`).join("");
    // its own touches and clicks aren't the map's
    for (const type of ["pointerdown", "mousedown", "touchstart", "click", "dblclick", "contextmenu"]) card.addEventListener(type, (e) => e.stopPropagation());
    card.addEventListener("click", (e) => {
      const b = e.target.closest("[data-i]");
      if (!b) return;
      closeMenu();
      items[Number(b.dataset.i)].run();
    });
    const markersNow = [];
    if (dot) {
      const el = document.createElement("div");
      el.className = "profile-dot";
      markersNow.push(new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map));
    }
    const cardMarker = new maplibregl.Marker({ element: card }).setLngLat(at).addTo(map);
    markersNow.push(cardMarker);
    // above the spot, else below it, else the side with more room; always
    // inside the visible map (a small phone with the panel open has little)
    const r = opts.room(), p = map.project(at), w = card.offsetWidth, h = card.offsetHeight, GAP = 18;
    const fitsAbove = p.y - GAP - h >= r.top + 8, fitsBelow = p.y + GAP + h <= r.bottom - 8;
    const above = fitsAbove || (!fitsBelow && p.y - r.top >= r.bottom - p.y);
    const cy = Math.max(r.top + 8 + h / 2, Math.min(r.bottom - 8 - h / 2, above ? p.y - GAP - h / 2 : p.y + GAP + h / 2));
    const cx = Math.max(r.left + 8 + w / 2, Math.min(r.right - 8 - w / 2, p.x));
    cardMarker.setOffset([cx - p.x, cy - p.y]);
    menu = { markers: markersNow, card };
    if (mouse) card.querySelector("button").focus({ preventScroll: true });
  }
  function closeMenu() {
    if (!menu) return;
    for (const m of menu.markers) m.remove();
    menu = null;
  }
  // Any touch or click outside the menu closes it; on the map, that's all it does.
  document.addEventListener("pointerdown", (e) => {
    tapClosedMenu = !!menu && !menu.card.contains(e.target) && map.getCanvasContainer().contains(e.target);
    if (menu && !menu.card.contains(e.target)) closeMenu();
  }, true);
  addEventListener("keydown", (e) => { if (menu && e.key === "Escape") closeMenu(); });
  // Esc unselects a selected leg too, once nothing else is open that Esc
  // closes first (the Map menu, the Help note, the Settings menu, a point
  // held). Capturing, so it sees them before their own Esc closes them.
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !mine() || !legSelected() || menu || held || document.querySelector("dialog[open]")) return;
    if (!$("p2p-help").hidden || !$("p2p-settings-menu").hidden) return;
    toScope("next");
  }, true);

  // Splits leg k (hit, from legAt) in two at the spot: the same line,
  // heights and surface, cut there, and the same routing. Its
  // Lap copies split the same way, sharing the new point and lines, so
  // they stay copies. An Undo step, like any new point.
  function addPointAt({ k, seg, t, at }) {
    const leg = state.legs[k], pts = leg.points;
    const length = lineLength(pts), d0 = lineLength(pts.slice(0, seg + 1)) + t * segLength(pts[seg], pts[seg + 1]);
    if (d0 < 1 || length - d0 < 1) return; // on a point already
    const point = [at[0], at[1]];
    const first = { points: [...pts.slice(0, seg + 1), point], elevation: leg.elevation && sliceHeights(leg.elevation, length, 0, d0),
      surface: leg.surface && leg.surface.filter(([s]) => s <= seg).map(([s, e, g]) => [s, Math.min(e, seg + 1), g]) };
    const second = { points: [point, ...pts.slice(seg + 1)], elevation: leg.elevation && sliceHeights(leg.elevation, length, d0, length),
      surface: cutSpans(leg.surface, seg) };
    const points = [state.points[0]], legs = [];
    state.legs.forEach((l, i) => {
      if (l.points === pts) {
        // a re-route of a half goes as a tap's would: to the new point, and from it (joined to the paths if it's off them)
        // a joined leg's halves stay joined; where it's cut, whether that's off the paths isn't known, so it's taken as off them
        const cut = l.joined ? [{ freeEnd: true }, { startFree: true }] : [{}, {}];
        legs.push({ ...l, ...first, ...cut[0], tap: l.tap && { ...l.tap, to: point, reach: reachAt(point) } });
        legs.push({ ...l, ...second, ...cut[1], tap: l.tap && { ...l.tap, from: point, join: l.joined || l.routing === "freehand" } });
        points.push(point);
      } else {
        legs.push(l);
      }
      points.push(state.points[i + 1]);
    });
    commit(points, legs);
  }
  // Removes point j (with its Lap copies, and a loop's start with its
  // finish, as moving it would), and nothing is routed again (the user,
  // 2026-11-26: it's only removing an anchor; mixed Freehand and routed
  // legs would go wrong): the line stays as it was. A via's two legs join
  // into one, with their routing (Shortest if they differ); nothing is
  // selected (the user, 2026-11-26).
  // The finish, or an open route's start: just its leg goes. A loop's
  // start: the next point becomes the start, and the last and first legs
  // join into the new last leg, still closed. The only point: the route
  // is empty. An Undo step.
  function removePoint(j) {
    const n = state.points.length;
    if (n === 1) return commit([], []);
    const { moving } = movingWith(j, true);
    const closed = samePoint(state.points[n - 1], state.points[0]);
    const loopStart = closed && moving.has(0) && moving.has(n - 1);
    const pts = [...state.points], legs = [...state.legs];
    for (const i of [...moving].sort((a, b) => b - a)) {
      if (loopStart && (i === 0 || i === n - 1)) continue;
      if (i === 0) { // an open route's start: the next point is
        const gone = legs.shift();
        pts.shift();
        if (endFree(gone)) placedFree.add(pts[0]);
      } else if (i === pts.length - 1) { // the finish
        legs.pop();
        pts.pop();
      } else { // a via: its legs join
        const joinedLeg = joinLegs(legs[i - 1], legs[i], i === 1 ? startFree() : endFree(legs[i - 2]));
        legs.splice(i - 1, 2, joinedLeg);
        pts.splice(i, 1);
      }
    }
    if (loopStart) {
      const first = legs.shift(), last = legs.pop();
      pts.shift();
      pts.pop();
      const joinedLeg = joinLegs(last, first, legs.length ? endFree(legs.at(-1)) : endFree(first));
      legs.push(joinedLeg);
      pts.push(pts[0]); // closed: it ends at its new start
      if (endFree(first)) placedFree.add(pts[0]);
    }
    commit(pts, legs);
  }
  // ----- a loop's start, and opening it up (the user, 2026-12-23) -----
  // Does the route end on its start?
  const isClosed = ({ points } = state) => points.length > 1 && samePoint(points[0], points.at(-1));
  // Start here: the same loop, from its point j. Nothing is routed again;
  // the old start stays as a point. An Undo step.
  function startFrom(j) {
    const { points, legs } = state;
    if (!isClosed() || !(j > 0 && j < points.length - 1)) return;
    if (endFree(legs[j - 1])) placedFree.add(points[j]); // off the paths, as it was put
    commit([...points.slice(j, -1), ...points.slice(0, j + 1)], [...legs.slice(j), ...legs.slice(0, j)]);
  }
  // Remove this leg, on a loop only: it opens up there, running from the
  // leg's end round to where the leg began (Reverse turns it round). A loop
  // had no way to be opened in Edit, where there's no last tap to undo. An
  // Undo step.
  function removeLeg(k) {
    const { points, legs } = state;
    if (!isClosed() || legs.length < 2) return;
    const pts = [...points.slice(k + 1, -1), ...points.slice(0, k + 1)];
    if (endFree(legs[k])) placedFree.add(pts[0]);
    commit(pts, [...legs.slice(k + 1), ...legs.slice(0, k)]);
  }

  // ----- cuts (the user, 2026-12-23; ROADMAP section 14, C) -----
  // The route can be cut at its points, to export it in pieces that join up
  // into the whole of it. A cut is a spot: the route is cut every time it
  // comes to a point there, so every lap is. It goes with its point when
  // that's moved, and with it when it's removed; it isn't kept with a saved
  // route, and changes nothing about the route itself.
  // The points a route can be cut at: all but where it starts and ends
  // (a lap's start is one of them, where the route comes through again).
  const partway = (points) => points.slice(1, -1);
  // cuts, without the spots the route no longer has a point partway along at
  function cutsOn(points, cuts) {
    if (!cuts.size) return cuts;
    const on = new Set(partway(points).map(pointKey));
    return new Set([...cuts].filter((c) => on.has(c)));
  }
  // The whole route, then its pieces in order, each a route of its own from
  // one cut to the next, as favourites keep them but with all the heights
  // the chart has (js/listexport.js).
  function cutRoute() {
    const { points, legs } = state;
    const every = (elevation, elevationStep) => ({ elevation, elevationStep });
    const at = [0, ...[...points.keys()].slice(1, -1).filter((i) => state.cuts.has(pointKey(points[i])))];
    const pieces = at.map((a, k) => {
      const b = at[k + 1] ?? points.length - 1, some = legs.slice(a, b);
      const r = routeOf(some, points.slice(a, b + 1));
      return { kind: "p2p", raw: r.raw, distance: r.distance, ...(r.surface && { surface: r.surface }),
        ...(r.elevation && { ...every(r.elevation, r.elevationStep), climb: r.climb }), ...waypointsOf(some) };
    });
    return { whole: favouriteOf(route, every), pieces };
  }
  function toggleCut(q) {
    record();
    const cuts = new Set(state.cuts), at = pointKey(q);
    if (!cuts.delete(at)) cuts.add(at);
    state.cuts = cuts;
    render({ save: false }); // the route is the same
  }

  // Legs a and b as one leg, their lines, heights and surfaces end to end (a Lap's copies joined the same way share one line, so they
  // stay copies). startFree: whether a's first point is off the paths.
  const joins = new WeakMap(); // a.points → b.points → the joined line
  function joinLegs(a, b, startFree) {
    let line = joins.get(a.points)?.get(b.points);
    if (!line) {
      const la = lineLength(a.points), lb = lineLength(b.points), shift = a.points.length - 1;
      line = {
        points: [...a.points, ...b.points.slice(1)],
        elevation: a.elevation && b.elevation ? joinHeights(a.elevation, la, b.elevation, lb) : null,
        // where one's surface isn't known, it's unknown ground
        surface: a.surface || b.surface ? [...spansOf(a), ...spansOf(b).map(([s, e, g]) => [s + shift, e + shift, g])] : null,
      };
      if (!joins.has(a.points)) joins.set(a.points, new WeakMap());
      joins.get(a.points).set(b.points, line);
    }
    const mixed = !!(a.mixed || b.mixed) || a.routing !== b.routing;
    const end = b.points.at(-1);
    return {
      ...line, joined: true, mixed,
      // its routing presumed: not chosen for either part, or not the same for both
      presumed: mixed || !!a.presumed || !!b.presumed,
      routing: mixed ? "shortest" : a.routing, // routed again, a mixed leg is Shortest (the user, 2026-11-26)
      minimiseClimb: mixed ? false : a.minimiseClimb,
      minimiseSoft: mixed ? false : a.minimiseSoft,
      startFree, freeEnd: endFree(b),
      // a tap's way, to re-route it as Last leg; none on a Lap's copies
      tap: a.tap || b.tap ? { from: a.tap?.from ?? a.points[0], to: b.tap?.to ?? end, join: a.tap?.join ?? startFree, reach: b.tap?.reach ?? reachAt(end) } : null,
    };
  }
  // A leg's surface spans, unknown ground all along where it has none.
  const spansOf = (l) => l.surface ?? (l.points.length > 1 ? [[0, l.points.length - 1, 0]] : []);
  // Heights ha over la metres, then hb over lb, evenly spaced over the two.
  function joinHeights(ha, la, hb, lb) {
    const length = la + lb, n = Math.max(2, Math.round(length / HEIGHT_STEP_M) + 1);
    const at = (hs, len, d) => {
      const f = (d / (len || 1)) * (hs.length - 1), i = Math.max(0, Math.min(Math.floor(f), hs.length - 2));
      return hs[i] + (f - i) * (hs[i + 1] - hs[i]);
    };
    return Array.from({ length: n }, (_, k) => {
      const d = (k / (n - 1)) * length;
      return d <= la ? at(ha, la, d) : at(hb, lb, d - la);
    });
  }
  // A mixed leg (Shortest) that couldn't be routed again, as a point was
  // moved: say why, and how to fix it (the user, 2026-11-26).
  function mixedRefused(reason, detail) {
    const why = NOT_REROUTED[reason]?.(detail) ?? "no answer from the server";
    return `Shortest can't route the joined leg: ${why}. Tap it to select it and switch it to Freehand, or drag its points nearer paths.`;
  }
  // Selecting the last leg is Last leg (when a tap placed it); any other,
  // the selected leg.
  function selectLeg(k) {
    if (k === state.legs.length - 1 && canCompare()) {
      toScope("last");
      selectedLast = true; // selected, so a tap unselects it as any selected leg (2026-12-07)
      return;
    }
    state.pick = k;
    toScope("leg", true);
  }

  // ----- the whole route -----
  // The legs as one route: its line, length, heights (evenly spaced, as
  // js/profile.js wants them), climb and descent, surface and where the
  // waypoints are along it.
  // Worked out again only when the route changes (render runs for much
  // else; 2026-11-30: a 1,000 km file's heights are 200,000 samples).
  let wholeOf = null; // { legs, points, session, route }
  function whole() {
    const { legs, points } = state;
    if (wholeOf?.legs === legs && wholeOf.points === points && wholeOf.session === session) return wholeOf.route;
    const route = wholeRoute();
    wholeOf = { legs, points, session, route };
    return route;
  }
  const wholeRoute = () => (state.legs.length ? routeOf(state.legs, state.points) : null);
  // legs, from the first of points to the last, as one route.
  function routeOf(legs, points) {
    const raw = [points[0]], spans = [];
    const legEnds = []; // metres from the start to each leg's end
    const samples = []; // [metres from the start, height]
    let distance = 0, known = false;
    for (const leg of legs) {
      const offset = raw.length - 1;
      raw.push(...leg.points.slice(1));
      // the surface: legs without (a GPX file's, until it's looked up) count as unknown ground
      known ||= !!leg.surface;
      for (const [s, e, g] of spansOf(leg)) {
        const last = spans.at(-1);
        if (last && last[2] === g && last[1] === offset + s) last[1] = offset + e;
        else spans.push([offset + s, offset + e, g]);
      }
      // a leg's heights run evenly over its own length, as measured here
      const length = lineLength(leg.points), hs = leg.elevation;
      if (hs) hs.forEach((h, k) => samples.push([distance + (k / (hs.length - 1)) * length, h]));
      distance += length;
      legEnds.push(distance);
    }
    const closed = samePoint(points.at(-1), points[0]);
    const r = {
      raw, distance, closed: false, // never smoothed round the end on the chart, even closed
      loopClosed: closed,
      surface: known ? totalsOf(raw, spans) : null,
      marks: legEnds.map((m, i) => ({ m, kind: i === legEnds.length - 1 && !closed ? "finish" : "via" })),
    };
    // a route opened in Edit without heights stays without (the user,
    // 2026-11-29: legs routed again would bring heights for bits of it)
    if (samples.length && !session.noHeights) Object.assign(r, profileOf(samples, distance));
    return r;
  }
  // The route's heights every HEIGHT_STEP_M from the legs' heights: legs
  // without (Freehand, where the ground's height isn't known) slope
  // straight between the heights either side. Smoothed and counted as the
  // backend does a loop's (climbOf), then averaged down to at most
  // PROFILE_POINTS for the chart, as the backend does (addElevation).
  function profileOf(samples, distance) {
    const n = Math.max(1, Math.round(distance / HEIGHT_STEP_M));
    const step = distance / n;
    const even = [];
    for (let i = 0, k = 1; i <= n; i++) {
      const d = i * step;
      while (k < samples.length - 1 && samples[k][0] < d) k++;
      const [d0, h0] = samples[Math.max(k - 1, 0)], [d1, h1] = samples[k] ?? samples[0];
      const t = d1 > d0 ? Math.max(0, Math.min(1, (d - d0) / (d1 - d0))) : 0;
      even.push(samples.length > 1 ? h0 + t * (h1 - h0) : h0);
    }
    const smoothed = smoothHeights(even, step);
    const { climb, descent } = climbOf(smoothed);
    const parts = Math.min(PROFILE_POINTS, n), halfPart = n / parts / 2;
    const elevation = [];
    for (let i = 0; i <= parts; i++) {
      const at = (i * n) / parts;
      const lo = Math.max(Math.ceil(at - halfPart), 0), hi = Math.min(Math.floor(at + halfPart), n);
      let sum = 0;
      for (let k = lo; k <= hi; k++) sum += smoothed[k];
      elevation.push(Math.round((sum / (hi - lo + 1)) * 10) / 10);
    }
    return { elevation, elevationStep: distance / parts, climb: Math.round(climb), descent: Math.round(descent) };
  }

  // ----- on the map -----
  function drawLine() {
    if (!mine()) return;
    ready.then(() => {
      shownKey = half(map.getZoom());
      const src = map.getSource(SRC);
      // while a point is moved, without its legs: the runs between them
      const runs = held ? heldRuns : pieces.length ? [pieces] : [];
      drawnArea = viewArea(runs);
      if (!runs.length) return src.setData(EMPTY);
      // Last leg lights up the last leg, a selected leg itself and its Lap copies, the rest dimmed
      const focus = held ? -1 : state.scope === "last" ? state.legs.length - 1 : state.scope === "leg" ? new Set(copiesOf(state.pick)) : -1;
      const drawn = drawnArea ? runs.flatMap((run) => clipRun(run, drawnArea)) : runs;
      src.setData({ type: "FeatureCollection", features: drawn.flatMap((run) => routeFeatures(run, shownKey, focus).features) });
    });
  }
  // A long route (a GPX file up to 1,000 km) zoomed in on a part is drawn
  // only round what's on screen, a screen's width and height further each
  // way, and again once the map moves past that: its lanes and corners are
  // worked out in screen pixels at every zoom, which for the whole 1,000 km
  // took ~0.1 s on a laptop (several times that on a phone) for the few km
  // in view (2026-11-30). The area drawn ({ w, e, s, n }), or null: all.
  const CLIP_FROM_POINTS = 4000;
  let drawnArea = null;
  function viewArea(runs) {
    if (runs.reduce((sum, run) => sum + run.reduce((m, p) => m + p.coords.length, 0), 0) < CLIP_FROM_POINTS) return null;
    const b = map.getBounds(), w = b.getEast() - b.getWest(), h = b.getNorth() - b.getSouth();
    const area = { w: b.getWest() - w, e: b.getEast() + w, s: b.getSouth() - h, n: b.getNorth() + h };
    const all = routeBounds && routeBounds.getWest() >= area.w && routeBounds.getEast() <= area.e && routeBounds.getSouth() >= area.s && routeBounds.getNorth() <= area.n;
    return all ? null : area;
  }
  // The parts of a run of pieces in area, as runs that each join up: a
  // point is kept where a segment from it crosses the area's box.
  function clipRun(run, area) {
    const out = [];
    let cur = null, open = false; // cur: the run being made; open: its last piece reached its piece's end
    const off = ([ax, ay], [bx, by]) => (ax < area.w && bx < area.w) || (ax > area.e && bx > area.e) || (ay < area.s && by < area.s) || (ay > area.n && by > area.n);
    for (const p of run) {
      const c = p.coords;
      let part = null;
      for (let i = 0; i < c.length; i++) {
        const on = (i > 0 && !off(c[i - 1], c[i])) || (i < c.length - 1 && !off(c[i], c[i + 1]));
        if (on) {
          if (!part) {
            part = { ...p, coords: [] };
            if (!(i === 0 && open && cur)) out.push((cur = []));
            cur.push(part);
          }
          part.coords.push(c[i]);
          open = i === c.length - 1;
        } else if (part) {
          part = null;
          open = false;
        }
      }
      if (!part) open = false;
    }
    return out.filter((r) => r.some((q) => q.coords.length > 1)).map((r) => r.filter((q) => q.coords.length > 1));
  }
  map.on("moveend", () => {
    if (!mine() || !drawnArea) return;
    const b = map.getBounds();
    if (b.getWest() < drawnArea.w || b.getEast() > drawnArea.e || b.getSouth() < drawnArea.s || b.getNorth() > drawnArea.n) drawLine();
  });
  // Smoothing and the lanes are set in screen pixels, so they're redone
  // when a zoom ends (lanes bunch up zoomed out and spread out zoomed in).
  map.on("zoomend", () => {
    if (mine() && (held ? heldRuns : pieces).length && half(map.getZoom()) !== shownKey) drawLine();
  });
  // The vias' dots always show, so you can see what a tap would land on (the
  // user, 2026-12-23; from 2026-11-29 they hid zoomed out past the whole
  // route), and zoomed far out they shrink with the start (js/map.js). On a
  // route with many (a long GPX file's dozens), one closer than VIA_GAP_PX
  // on screen (less as they shrink) to the last one shown, or the start or
  // finish, still hides, so the whole route isn't a string of beads; zooming
  // in spreads them out and they come back (2026-11-30, the user). Only for
  // presentation: a tap still snaps to a hidden one. One being moved stays.
  const VIA_GAP_PX = 20, THIN_FROM_VIAS = 12;
  function syncVias() {
    if (!mine()) return;
    const gap = VIA_GAP_PX * syncMarkerSize();
    const vias = markers.filter((m) => m.getElement().classList.contains("wp-via"));
    const thin = vias.length > THIN_FROM_VIAS;
    const pts = state.points, n = pts.length;
    let last = thin && n ? map.project(pts[0]) : null;
    const end = thin && n > 1 && !samePoint(pts[n - 1], pts[0]) ? map.project(pts[n - 1]) : null;
    vias.sort((a, b) => a.getElement().dataset.at - b.getElement().dataset.at);
    for (const mk of vias) {
      const el = mk.getElement();
      let show = true;
      if (thin && el.classList.contains("wp-cut")) last = map.project(mk.getLngLat()); // a cut always shows
      else if (thin && !el.classList.contains("wp-held")) {
        const p = map.project(mk.getLngLat());
        show = p.dist(last) >= gap && (!end || p.dist(end) >= gap);
        if (show) last = p;
      }
      el.classList.toggle("wp-thin", !show);
    }
  }
  map.on("zoom", syncVias);
  // and the start and finish shrink further out than zoom 12 and the whole route (js/map.js)
  shrinkMarkers(map, () => (mine() && route ? { raw: route.raw, padding: opts.padding() } : null));
  // The panel growing, shrinking or folding moves where the whole route
  // fits, with no zoom to say so: a route opened in Edit stays where the
  // map was, and was judged against the panel half grown.
  if ("ResizeObserver" in window) {
    new ResizeObserver(() => {
      if (!mine()) return;
      syncVias();
    }).observe(document.querySelector(".deck"));
  }
  document.querySelector(".deck").addEventListener("panelsettled", () => { if (mine()) syncVias(); }); // put away or back (js/panel.js)
  // Start (pink), vias (dark beads) and finish (chequered). Passing the
  // start again keeps it the start, and a closed route has no finish on
  // top of it. A tap near one lands on it (snap). Each can be dragged
  // (data-at: the point a drag moves; where points share a spot, the most
  // recent, as it's on top); while one is, it's at held.spot, and the
  // points moving with it have no markers of their own.
  function placeMarkers() {
    for (const m of markers) m.remove();
    markers = [];
    heldMarker = null;
    if (!mine()) return;
    const pts = state.points, n = pts.length;
    // the point being placed (UI.md "Placing a point"): the end it will be,
    // pale and pulsing, on its own; the route's markers stay as they are
    // until its leg is in, so a quick answer changes nothing in between
    if (placing) {
      const el = document.createElement("div");
      el.className = `wp ${n ? "wp-fin" : "wp-start"} wp-wait`;
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", n ? "New point, being routed" : "Start, being placed");
      markers.push(new maplibregl.Marker({ element: el }).setLngLat(placing.spot).addTo(map));
    }
    if (!n) return;
    const add = (ll, cls, label, j) => {
      const el = document.createElement("div");
      el.className = `wp ${cls} wp-drag`;
      el.dataset.at = j;
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", label);
      const m = new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(map);
      markers.push(m);
      if (cutAt(pts[j])) {
        el.classList.add("wp-cut");
        el.insertAdjacentHTML("beforeend", `<span class="wp-scissors">${ICON_CUT}</span>`);
        el.setAttribute("aria-label", `${label}, cut here`);
      }
      if (held?.j === j) {
        heldMarker = m;
        if (!held.id) el.classList.add("wp-held");
      }
    };
    const cutAt = (q) => state.cuts.has(pointKey(q));
    const moves = (i) => !!held?.moving.has(i);
    const at = (i) => (moves(i) ? held.spot : pts[i]);
    const closed = n > 1 && samePoint(pts[n - 1], pts[0]);
    // vias: one marker a spot, for its most recent point; none under the
    // start or the finish (after a lap, say), nor for points moving with the held one
    const vias = new Map();
    for (let i = 1; i < n - 1; i++) {
      if (moves(i) || samePoint(at(i), at(0)) || (!closed && samePoint(at(i), at(n - 1)))) continue;
      vias.set(`${pts[i][0].toFixed(6)},${pts[i][1].toFixed(6)}`, i);
    }
    for (const i of vias.values()) add(pts[i], "wp-via", `Via point ${i}`, i);
    if (held && held.j > 0 && held.j < n - 1 && !held.moving.has(0) && !held.moving.has(n - 1)) add(held.spot, "wp-via", `Via point ${held.j}`, held.j);
    if (n > 1 && !closed) add(at(n - 1), "wp-fin", "Finish", n - 1);
    add(at(0), "wp-start", "Start", 0); // last, so it's on top
    syncVias();
  }

  // ----- the panel and top bar -----
  const smooth = createSmoother();
  // Route info (UI.md "Disclosure", 2026-12-03, the user: as Loop's, in
  // place of the grip A to B and Edit had on phones): the pill on the
  // panel's top edge opens the chart and the surface in a drawer above the
  // leg's controls, at every width. It starts shut (2026-11-30, the user:
  // on a phone the chart took half the screen as soon as there was a leg,
  // and grew and shrank again with Undo and Redo of the first one), and
  // stays as you leave it, in A to B and Edit alike. Short screens have no
  // tab and show the drawer always (CSS).
  const infoTab = $("p2p-info-tab");
  const PHONE = matchMedia("(max-width: 899px)");
  const infoOpen = () => body.classList.contains("p2p-info-open");
  const tabShown = () => getComputedStyle(infoTab).display !== "none";
  // keep: once opened, move the map so the panel covers none of the route
  // (keepInView; false: not when the map is going back to a view that was
  // clear already; or keepInView's options). true: zooming out only if the
  // whole route was in view before (zoomed in on a part of it, the map
  // stays, 2026-11-30).
  function setInfo(open, keep = true) {
    infoTab.setAttribute("aria-expanded", open);
    if (infoOpen() === open) return;
    const how = keep === true ? (routeClear() ? {} : { panOnly: true }) : keep;
    const moved = smooth([$("p2p-details")], open, () => body.classList.toggle("p2p-info-open", open));
    if (open && how) moved.then(() => keepInView(how), () => {}); // opened: it may cover the route now
  }
  infoTab.addEventListener("click", own(() => setInfo(!infoOpen())));

  // ----- the routing -----
  // The routing and Minimise climb sit under a heading that says what they
  // change (the user, 2026-11-22; UI.md "Scope heading"). Next leg, as it
  // starts: they only set how the next tap is routed, so they can be
  // switched freely mid-route. Tap the heading for Last leg: the chips show
  // the last leg's routing, the map lights that leg up and dims the rest,
  // and each change re-routes it as if its point were tapped again, to
  // compare. One routing either way: what's chosen for the last leg goes
  // on to the next tap. Last leg lasts until the route changes (a point
  // placed, Lap, Clear, Undo; a refused tap places nothing, so it stays),
  // and is only offered when a tap placed the last leg (a lap's copies
  // stay as they are). A change that can't re-route it changes nothing:
  // the routing goes back to the leg's and the pink toast says why.
  // Selected leg, the third (the user, 2026-11-26), comes only with a leg
  // selected from the leg menu, its own dot appearing: the same for that
  // leg (and its Lap copies), its points staying put. Its routing doesn't
  // go on to the next tap: going back to Next leg brings that one back.
  // A change of its routing is an Undo step, as under Last leg.
  // A presumed leg (its routing never chosen: one that came with a route
  // opened in Edit, or a mixed one) lights no chip under Last leg or
  // Selected leg, and the settings show its own (off); a chip routes it
  // that way, and a setting waits for one (the user, 2026-12-14). Under
  // Last leg the next tap keeps its own routing meanwhile, until a chip
  // routes the last leg: then that one goes on, as ever.
  const SCOPES = ["next", "last", "leg"]; // in the heading's order; maybe a whole-route one later (the user)
  let choiceGen = 0; // counts changes and Undos, so only the newest change is acted on
  const canCompare = () => !!state.legs.at(-1)?.tap;
  // The scopes on offer now, in the heading's order: Selected leg only
  // while a leg is selected.
  const scopes = () => SCOPES.filter((s) => s === "next" || (s === "last" && canCompare()) || (s === "leg" && state.pick != null));
  // A leg and a Lap's copies of it (the same leg, sharing one line), by index.
  const copiesOf = (k) => state.legs.flatMap((l, i) => (l.points === state.legs[k]?.points ? [i] : []));
  let nextChoice = null; // the next leg's routing and settings, kept while a leg is selected or a presumed last leg is shown
  let pickLegs = new Map(); // the selected leg as routed each way so far, by routing, to go back to at once
  const routingKey = ({ routing, minimiseClimb, minimiseSoft, joined, presumed }) => (joined || presumed ? "joined" : routing === "freehand" ? routing : `${routing}|${minimiseClimb}|${!!minimiseSoft}`);
  function renderChoices() {
    for (const b of document.querySelectorAll("[data-routing]")) {
      const on = !state.unchosen && b.dataset.routing === state.routing;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", on);
    }
    $("p2p-climb").setAttribute("aria-checked", state.minimiseClimb);
    $("p2p-soft").setAttribute("aria-checked", state.minimiseSoft);
    // the settings button's dot: something in it is on
    const on = [state.minimiseClimb && "Minimise climb", state.minimiseSoft && "Minimise soft ground"].filter(Boolean);
    $("p2p-settings").classList.toggle("on", on.length > 0);
    $("p2p-settings").setAttribute("aria-label", `Routing settings${on.length ? `: ${on.join(" and ")} on` : ""}`);
  }
  const SCOPE_NAMES = { next: "Next leg", last: "Last leg", leg: "Selected leg" };
  function renderScope() {
    if ((state.scope === "last" && !canCompare()) || (state.scope === "leg" && !(state.pick < state.legs.length))) resetScope();
    const on = scopes(), can = on.length > 1, s = state.scope, btn = $("p2p-scope");
    btn.disabled = !can;
    $("p2p-title").textContent = SCOPE_NAMES[s];
    $("p2p-settings-title").textContent = SCOPE_NAMES[s]; // the settings are for the leg(s) the heading names
    $("p2p-scope-dots").querySelectorAll("i").forEach((d, i) => { d.hidden = i >= on.length; });
    $("p2p-scope-dots").style.setProperty("--at", Math.max(0, on.indexOf(s)));
    const what = !can ? "" : s !== "next" ? "Tap to go back to the next leg" : "Tap to compare routings for the last leg";
    btn.setAttribute("aria-label", `${SCOPE_NAMES[s]} routing${what ? `. ${what}` : ""}`);
    btn.title = what;
    $("p2p-routing").setAttribute("aria-label", `Routing for the ${SCOPE_NAMES[s].split(" ")[0].toLowerCase()} leg`);
  }
  $("p2p-scope").addEventListener("click", own(() => {
    const on = scopes();
    if (on.length < 2) return;
    toScope(on[(on.indexOf(state.scope) + 1) % on.length]);
  }));
  // Changes the scope (picked: a leg has just been selected, state.pick).
  // Leaving Selected leg ends the selection and brings back the next leg's
  // routing.
  function toScope(s, picked = false) {
    selectedLast = false;
    closeMenu();
    choiceGen++; // a re-route on its way was for the scope before
    if (s === "leg") {
      keepNext();
      if (picked) { const leg = state.legs[state.pick]; pickLegs = new Map([[routingKey(leg), leg]]); }
    } else if (state.scope !== "next") {
      resetScope();
    }
    if (s !== "leg") state.pick = null;
    state.scope = s;
    if (s === "last") followLast();
    if (s === "leg") followPick();
    renderScope();
    drawLine();
  }
  // The next leg's routing and settings, kept aside while the chips show a
  // leg's that doesn't go on to the next tap (once: what was kept stays).
  function keepNext() {
    nextChoice ??= { routing: state.routing, minimiseClimb: state.minimiseClimb, minimiseSoft: state.minimiseSoft };
  }
  // Back to Next leg, without drawing (the route is changing: a point
  // placed or moved, a Lap, Clear, Undo).
  function resetScope() {
    if (nextChoice || state.unchosen) {
      Object.assign(state, nextChoice ?? {}, { unchosen: false });
      renderChoices();
    }
    nextChoice = null;
    state.scope = "next";
    state.pick = null;
    selectedLast = false;
  }
  function choose(change) {
    Object.assign(state, change);
    renderChoices();
    if (state.scope === "next" || state.unchosen) return; // the next leg's, nothing to re-route (or a presumed leg's setting, before a routing's chosen)
    const gen = ++choiceGen, want = { routing: state.routing, minimiseClimb: state.minimiseClimb, minimiseSoft: state.minimiseSoft };
    const job = state.scope === "last" ? reroute.bind(null, state.legs.at(-1), want, gen) : rerouteLeg.bind(null, state.pick, want, gen);
    const note = waitNote("Still waiting for a connection to re-route that leg.");
    queue = queue.then(() => gen === choiceGen && job()).finally(() => note(true)).catch((err) => {
      console.error(err);
      toast(`Couldn't re-route ${state.scope === "last" ? "the last" : "that"} leg. Try again?`);
    });
  }
  // Freehand doesn't use Minimise climb, so switching it leaves a Freehand
  // leg be. A joined leg isn't routed end to end, whatever its parts were,
  // and a presumed one wasn't routed by its routing.
  const routedAs = (leg, { routing, minimiseClimb, minimiseSoft }) =>
    !leg.joined && !leg.presumed && leg.routing === routing && (routing === "freehand" || (leg.minimiseClimb === minimiseClimb && !!leg.minimiseSoft === !!minimiseSoft));
  // leg: the last leg when the change was made, the one on show. A tap
  // still on its way then places its own leg first, and that's left be.
  async function reroute(leg, want, gen) {
    // the leg by its line, which a Freehand leg's heights coming in keep (fillHeights)
    if (state.legs.at(-1)?.points !== leg.points || routedAs(leg, want)) return;
    const got = await legFor(leg.tap, want);
    if (gen !== choiceGen || state.legs.at(-1)?.points !== leg.points) return; // changed again meanwhile, or Undo, or Clear
    if (got.refused) {
      if (state.scope === "last") followLast();
      return toast(notRerouted(got.refused, got.detail, want, "the last leg"), 4500);
    }
    // its new end, and the start too if it's the first leg (as in tapAt)
    const legs = [...state.legs.slice(0, -1), got.leg];
    const points = legs.length > 1 ? state.points.slice(0, -1) : [got.leg.points[0]];
    record(true); // an Undo step
    state.points = [...points, got.leg.points.at(-1)];
    state.legs = legs;
    nextChoice = null; // its routing chosen now, it goes on to the next tap
    render();
  }
  // The selected leg k (and its Lap copies) routed want's way between its
  // two points, which stay exactly where they are, so the legs either side
  // still meet it: from a point off the paths it starts with a straight
  // join; an end off the paths is refused (as for a tap). Ways seen before
  // come back at once. An Undo step (the user, 2026-11-26).
  async function rerouteLeg(k, want, gen) {
    const leg = state.legs[k];
    if (!leg || state.scope !== "leg" || routedAs(leg, want)) return;
    let next = pickLegs.get(routingKey(want));
    if (!next) {
      const from = state.points[k], to = state.points[k + 1];
      const join = k === 0 ? startFree() : endFree(state.legs[k - 1]);
      const got = await legFor({ from, to, join, reach: reachAt(to) }, want);
      if (gen !== choiceGen || state.legs[k]?.points !== leg.points) return; // changed again meanwhile, or the route changed
      if (got.refused) {
        followPick();
        const fix = leg.mixed ? " Switch it to Freehand, or drag its points nearer paths." : "";
        return toast(notRerouted(got.refused, got.detail, want, "that leg") + fix, fix ? 8000 : 4500);
      }
      next = { ...got.leg, points: [from, ...got.leg.points.slice(1, -1), to] };
      pickLegs.set(routingKey(want), next);
    }
    const swap = new Map(copiesOf(k).map((i) => [state.legs[i], { ...next, tap: state.legs[i].tap ? next.tap : null }]));
    record(true);
    state.legs = state.legs.map((l) => swap.get(l) ?? l);
    render();
  }
  // A change of routing that couldn't re-route the last leg, or a selected
  // one, for the pink toast (the user, 2026-11-22: the warning line under
  // the chips grew the panel and moved them from under the finger).
  // same_point: as far as paths go, its point is where it sets off.
  const ROUTING_NAMES = { pleasant: "Pleasant", shortest: "Shortest", freehand: "Freehand" };
  const NOT_REROUTED = {
    no_path_near: ({ end }) => end === "from" ? "no path within 300 m of where it starts" : "its end is off the paths",
    no_nearer: () => "no path comes nearer its end",
    same_point: () => "no path comes nearer its end",
    no_route: () => "no way along paths between its ends",
    no_map: () => "no map data there",
  };
  function notRerouted(reason, detail, { routing, minimiseClimb, minimiseSoft }, which) {
    const why = NOT_REROUTED[reason];
    if (!why) return `No answer from the server, so ${which} stays as it was. Try again?`;
    const set = [minimiseClimb && "Minimise climb", minimiseSoft && "Minimise soft ground"].filter(Boolean).join(" and ");
    return `${ROUTING_NAMES[routing]}${set && routing !== "freehand" ? ` with ${set}` : ""} can't route ${which}: ${why(detail)}. It stays as it was.`;
  }
  // The routing shown becomes the last leg's (going to Last leg, or after
  // a change that couldn't re-route it). A Freehand leg leaves the
  // settings as they are: it doesn't use them. A presumed one lights no
  // chip, the next leg's routing kept aside meanwhile.
  function followLast() {
    const leg = state.legs.at(-1);
    if (!leg?.tap) return;
    if (leg.presumed) keepNext();
    follow(leg);
  }
  // The same for the selected leg (a joined one shows its routing, the
  // one it's routed again with, unless it's presumed).
  function followPick() {
    const leg = state.legs[state.pick];
    if (leg) follow(leg);
  }
  function follow(leg) {
    state.unchosen = !!leg.presumed;
    if (!leg.presumed) state.routing = leg.routing; // presumed: the chips' own stays, unlit
    if (leg.routing !== "freehand") Object.assign(state, { minimiseClimb: leg.minimiseClimb, minimiseSoft: !!leg.minimiseSoft });
    renderChoices();
  }
  // A joined leg's line isn't routed end to end, so its own chip, lit
  // already, routes it end to end too. With none lit (a presumed leg),
  // any chip routes it.
  const inScope = () => (state.scope === "last" ? state.legs.at(-1) : state.scope === "leg" ? state.legs[state.pick] : null);
  $("p2p-routing").addEventListener("click", own((e) => {
    const b = e.target.closest("[data-routing]");
    if (!b || (b.dataset.routing === state.routing && !state.unchosen && !inScope()?.joined)) return;
    choose({ routing: b.dataset.routing, unchosen: false });
  }));
  $("p2p-climb").addEventListener("click", own(() => choose({ minimiseClimb: !state.minimiseClimb })));
  $("p2p-soft").addEventListener("click", own(() => choose({ minimiseSoft: !state.minimiseSoft })));

  // The settings button (UI.md "Settings menu", 2026-11-30, the user: it
  // took Minimise climb's place, to make room for Minimise soft ground):
  // a card over the map with a switch for each, under the scope they
  // change. A tap elsewhere, Esc or the button again closes it.
  const setBtn = $("p2p-settings"), setMenu = $("p2p-settings-menu");
  function showSettings(on) {
    if (on) showHelp(false);
    setMenu.hidden = !on;
    setBtn.setAttribute("aria-expanded", on);
    fitCard(setMenu);
  }
  setBtn.addEventListener("click", own(() => showSettings(setMenu.hidden)));
  document.addEventListener("pointerdown", (e) => {
    if (setMenu.hidden || setMenu.contains(e.target) || setBtn.contains(e.target)) return;
    showSettings(false);
    if (mine() && map.getCanvasContainer().contains(e.target)) tapClosedMenu = true;
  }, true);
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || setMenu.hidden) return;
    const inside = setMenu.contains(document.activeElement);
    showSettings(false);
    if (inside || document.activeElement === document.body) setBtn.focus();
  });

  // The "?" after the heading: a few lines on what the words mean (the
  // user, 2026-11-30; UI.md "Help note"). A tap anywhere (the "?" too),
  // Esc or leaving the mode closes it; it changes nothing else.
  const helpBtn = $("p2p-help-btn"), help = $("p2p-help");
  function showHelp(on) {
    if (on && !setMenu.hidden) showSettings(false);
    help.hidden = !on;
    helpBtn.setAttribute("aria-expanded", on);
    fitCard(help);
  }
  helpBtn.addEventListener("click", own(() => showHelp(help.hidden)));
  document.addEventListener("pointerdown", (e) => {
    if (help.hidden || helpBtn.contains(e.target)) return;
    showHelp(false);
    // on the map, closing it is all the tap does (as the map menu's)
    if (mine() && map.getCanvasContainer().contains(e.target)) tapClosedMenu = true;
  }, true);
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || help.hidden) return;
    showHelp(false);
    if (help.contains(document.activeElement) || document.activeElement === document.body) helpBtn.focus();
  });

  // save: false for what isn't a change of the route (heights or a surface
  // looked up for one opened without them), so a favourite isn't moved or
  // rewritten for it (keepFound keeps what came).
  // Undo whenever there's something to take back (a Clear too, or a point
  // still being placed), Redo whenever something's undone.
  function syncUndo() {
    if (!mine()) return;
    const can = undos.length > 0 || !!placing;
    body.classList.toggle("p2p-can-undo", can);
    $("p2p-undo").disabled = !can;
    $("p2p-redo").disabled = !redos.length;
    body.classList.toggle("p2p-can-redo", redos.length > 0);
  }
  function render({ save = true } = {}) {
    closeMenu();
    // the route changed under a point being moved (Undo, Clear, a re-route): it goes back
    if (held && (state.points !== held.points || state.legs !== held.legs)) {
      const was = held;
      letGo();
      if (was.over) hideToast();
      if (!was.id) drag.cancel();
    }
    const was = route;
    route = whole();
    if (route !== was) routeBounds = route ? boundsOf(route.raw) : null;
    pieces = routePieces(state.legs);
    if (save) scheduleSave(); // a hearted route's favourite follows it
    if (!mine()) return; // the panel and map are the other copy's
    const n = state.points.length;
    body.classList.toggle("p2p-has-point", n > 0);
    body.classList.toggle("p2p-has-leg", !!route);
    // Edit with nothing in it: the choice of a route to edit
    body.classList.toggle("edit-empty", EDIT && !n);
    if (EDIT && !n) renderOffer();
    // the top bar: what a tap does next, then (with a route) the distance
    $("p2p-hint").textContent = n ? "Tap to add a point" : EDIT ? "Choose a route" : "Tap to set start"; // Edit's: short, as its card says the rest ("…to edit" wrapped at 360 px)
    // Undo and Clear: Clear only with something to clear, Undo whenever
    // there's something to take back (a Clear too)
    syncUndo();
    $("p2p-clear").hidden = !n;
    // Lap, while the route ends on a spot it came through before (so
    // still there after a lap), with how long the lap is, and after a Lap
    // how many times the route runs it, in the arrow
    const lap = lapAt(), lapLength = lap ? route.distance - lap.from : 0;
    const lapWas = !$("p2p-lap").hidden;
    $("p2p-lap").hidden = lapLength < LAP_MIN_M;
    // Lap appearing goes up a row on a narrow phone (under ~410 px), over
    // the map, where it covered the route (a point under it couldn't be
    // tapped or held; found testing, 2026-11-29): the map keeps the route
    // clear of it, panning only (the user, 2026-11-30: no zooming out right
    // after a tap), and where the route doesn't fit at this zoom, at least
    // its end, where the tap was. Not while a route opened is being framed
    // (frameNext), which allows for it already.
    if (!lapWas && lapLength >= LAP_MIN_M && routeShown && !frameNext) requestAnimationFrame(() => keepInView({ panOnly: true, anchor: state.points.at(-1) }));
    if (lapLength >= LAP_MIN_M) {
      const count = state.lap?.count ?? 0;
      $("p2p-lap-km").textContent = `${km(lapLength)} km`;
      $("p2p-lap-count").textContent = count || "";
      $("p2p-lap-count").classList.toggle("two-digits", count > 9);
      $("p2p-lap").setAttribute("aria-label", `Lap, ${km(lapLength)} km${count ? `, ${count} laps so far` : ""}`);
    }
    syncHeart();
    renderScope(); // Last leg only while a tap placed the last leg (before drawLine: it lights it up)
    placeMarkers();
    drawLine();
    drawHeld();
    showRoute();
  }

  // The route's part of the panel (the distance, chart, surface, Export
  // and heart) grows in with the first leg, so the panel's top glides up,
  // and then the map moves if it must, so the bigger panel covers none of
  // the route. When Undo or Clear take the last leg away it shrinks out,
  // still showing what it did until it's gone.
  const routeParts = () => [...document.querySelectorAll(".p2p-details, .p2p-actions")];
  let routeShown = body.classList.contains("p2p-has-route"); // where the panel is going
  // Edit opening a route (one on screen, or a GPX file), or Back bringing
  // one back: it's framed as Focus frames it, once the panel has grown to
  // take it (the user, 2026-11-29: every new route framed, like Focus).
  // Set around the commit or Undo that shows it.
  let frameNext = false;
  function fillRoute() {
    if (route) $("p2p-distance").textContent = (route.distance / 1000).toFixed(2);
    renderSurfaceInfo();
    drawProfile();
    // No heights (GPS art, some GPX; 2026-11-26): no chart, but its header
    // line stays, saying so, with Reverse.
    const el = $("p2p-profile"), none = !!route && !route.elevation;
    el.classList.toggle("no-heights", none);
    if (none) {
      el.hidden = false;
      el.querySelector(".profile-value").textContent = "No heights for this route";
    }
  }
  function showRoute() {
    if (!!route === routeShown) {
      if (route) fillRoute();
      if (route && frameNext) focus(); // the panel already has its room
      return;
    }
    routeShown = !!route;
    if (route) {
      const place = frameNext ? focus : keepInView;
      // Where that would leave hardly any map (a small phone, 320×568: ~36 px;
      // 2026-11-26, the user), Route info, if open, shuts instead.
      smooth(routeParts(), true, () => { body.classList.add("p2p-has-route"); fillRoute(); })
        .then(() => {
          if (!tooLittleMap()) return place();
          setInfo(false);
          setTimeout(place, 320); // once shut (280 ms), in what's left
        }, () => {});
    } else {
      smooth(routeParts(), false, () => { body.classList.remove("p2p-has-route"); fillRoute(); });
    }
  }
  const MIN_MAP_PX = 100; // less map than this between the top bar and the panel with Route info open: it shuts
  const tooLittleMap = () => {
    if (!mine() || !infoOpen() || !tabShown()) return false;
    const r = opts.room();
    return r.bottom - r.top < MIN_MAP_PX;
  };
  // The room clear of the panel, the top bar and the buttons over the map,
  // in px on the map, and the box round lls ([lon, lat]) there.
  function roomNow() {
    const pad = opts.padding(), el = map.getContainer();
    return { pad, left: pad.left, top: pad.top, right: el.clientWidth - pad.right, bottom: el.clientHeight - pad.bottom };
  }
  function boxOf(lls) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const ll of lls) {
      const p = map.project(ll);
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    return { x0, y0, x1, y1 };
  }
  // (a pixel's give: a route fitted just before sits exactly on the edge, and easing to where it already was ran an empty half-second move)
  const inside = (b, r) => b.x0 >= r.left - 1 && b.x1 <= r.right + 1 && b.y0 >= r.top - 1 && b.y1 <= r.bottom + 1;
  const fits = (b, r) => b.x1 - b.x0 <= r.right - r.left && b.y1 - b.y0 <= r.bottom - r.top;
  // Whether the whole route is clear of the panel and the rest now.
  const routeClear = () => !!route && inside(boxOf(route.raw), roomNow());
  // The smallest pan that brings box b inside room r.
  function panInto(b, r) {
    const dx = b.x0 < r.left ? b.x0 - r.left : b.x1 > r.right ? b.x1 - r.right : 0;
    const dy = b.y0 < r.top ? b.y0 - r.top : b.y1 > r.bottom ? b.y1 - r.bottom : 0;
    map.panBy([dx, dy], { duration: 450 });
  }
  // Moves the map as little as it can so the whole route is clear of the
  // panel, the top bar and the buttons over the map: a pan if it fits at
  // this zoom, else zoomed out to fit. Never zooms in.
  // panOnly: never zooms either (the user, 2026-11-30: zooming out after
  // Lap appeared, or after a point was dropped while zoomed in on a
  // detail, threw the view away). Where the route doesn't fit at this
  // zoom, it keeps just anchor ([lon, lat], the point just worked on)
  // clear, with room for its marker, if one is given.
  const ANCHOR_PX = 28;
  function keepInView({ panOnly = false, anchor = null } = {}) {
    if (!mine() || !route) return;
    const room = roomNow(), b = boxOf(route.raw);
    if (inside(b, room)) return;
    if (fits(b, room)) return panInto(b, room);
    if (panOnly) {
      if (!anchor) return;
      const p = map.project(anchor), a = { x0: p.x - ANCHOR_PX, x1: p.x + ANCHOR_PX, y0: p.y - ANCHOR_PX, y1: p.y + ANCHOR_PX };
      if (!inside(a, room)) panInto(a, room);
      return;
    }
    const sw = map.unproject([b.x0, b.y1]), ne = map.unproject([b.x1, b.y0]);
    const camera = map.cameraForBounds([sw, ne], { padding: room.pad, maxZoom: map.getZoom() });
    if (camera) map.easeTo({ ...camera, duration: 550 });
  }

  // Focus (js/modes.js): the whole route framed, or just A before there's a
  // leg, clear of the panel, the top bar and Undo and Clear. Nothing before A.
  const canFocus = () => state.points.length > 0;
  function focus() {
    if (state.points.length) frameOnMap(map, route ? [...route.raw, ...state.points] : state.points, opts.padding());
  }

  // A tap that placed no point says why in the pink toast, like a change
  // of routing that couldn't re-route the last leg (the user, 2026-11-23:
  // every routing error in the toast). reason: as the leg service gives it.
  const REFUSED = {
    too_far: ({ far }) => `That point is ${far ? `${Math.round(far / 1000)} km` : "too far"} from the last one in a straight line, and legs go up to ${MAX_LEG_M / 1000} km, so routing stays quick. For a longer route, add points along the way.`,
    no_path_near: ({ end, drop }) => end === "from"
      ? "No paths near the last point: it's more than 300 m from any path or street we can route on, so this leg can't follow one. Use Freehand until you're nearer one."
      : `${end === "start" ? "Can't start there" : "Can't route to that spot"}: there's no path or street we can route on right there. It may be private or closed, or a road with nowhere to walk, even where the map draws one. ${drop ? "Drop it on a path or street." : "Tap on a path or street, or use Freehand."}`,
    no_nearer: () => "No path goes nearer: the closest a path or street comes to that point is where the route already ends. Use Freehand to go off the paths, or tap further along one.",
    no_route: () => "No route found: the map knows no way along paths and streets between these points. Try a point nearby, or use Freehand.",
    no_map: () => "No map data here yet. Freehand works anywhere.",
    offline: () => "Couldn't route that leg: no answer from the server. Check your connection and try again, or use Freehand.",
  };
  // A tap that found nothing to route on says what the map draws there
  // (js/spot.js: a trunk road, a private road, water, with its name), if
  // it can. Long messages stay up longer, to be read.
  function refuse(reason, detail = {}) {
    if (reason === "same_point") return;
    const specific = reason === "no_path_near" && detail.end !== "from" && detail.at &&
      whyNotHere(map, detail.at, TAP_PX, detail.end === "start", !!detail.drop);
    const msg = specific || (REFUSED[reason] ?? REFUSED.offline)(detail);
    toast(msg, Math.min(9000, Math.max(4500, msg.length * 50)));
  }

  // What the ground is like (js/surface.js, 2026-11-30; it replaced the
  // line about uncertain paths): the km of each kind under the chart, its
  // bar along the chart's bottom, soft ground dashed on the map. A route
  // without heights has a bar of its own. surfaceLooking: a GPX file's or a
  // favourite's surface is being looked up.
  let surfaceLooking = false;
  function renderSurfaceInfo() {
    const s = route?.surface ?? null;
    renderSurface($("p2p-surface"), s, { bar: s && !route.elevation ? runsOf(route.raw, s.spans, route.distance) : null, pending: !s && surfaceLooking });
  }
  attachSurfaceHelp($("p2p-surface").querySelector(".help-btn"), $("p2p-surface-help"));

  // The elevation profile, drawn to the panel's width (so again when that
  // changes), with a dot on the route where you're reading it.
  function drawProfile() {
    // where it's cut, as on the map (marks[i] is where leg i ends: points[i + 1])
    const { points, cuts } = state;
    route?.marks.forEach((k, i) => { k.cut = i + 2 < points.length && cuts.has(pointKey(points[i + 1])); });
    renderProfile($("p2p-profile"), route?.elevation ? route : null, { onPoint: markPoint });
  }
  function markPoint(f) {
    if (f === null || !route) {
      pointMarker?.remove();
      pointMarker = null;
      return;
    }
    const at = pointAlong(route.raw, f);
    if (!pointMarker) {
      const el = document.createElement("div");
      el.className = "profile-dot";
      pointMarker = new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map);
    } else {
      pointMarker.setLngLat(at);
    }
  }
  let chartSize = "";
  if ("ResizeObserver" in window) {
    new ResizeObserver(([e]) => {
      if (!mine()) return;
      const size = `${Math.round(e.contentRect.width)}x${Math.round(e.contentRect.height)}`;
      if (e.contentRect.width === 0) chartSize = "";
      else if (size !== chartSize && route?.elevation) {
        chartSize = size;
        drawProfile();
      }
    }).observe($("p2p-profile").querySelector(".profile-chart"));
  }

  // ----- Undo, Clear, Export, favourite -----
  $("p2p-undo").addEventListener("click", own(undo));
  $("p2p-reverse").addEventListener("click", own(reverseRoute));
  $("p2p-redo").addEventListener("click", own(redo));
  $("p2p-lap").addEventListener("click", own(addLap));
  $("p2p-clear").addEventListener("click", own(clear));
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  // icons only, so laptops say what they are, and their keys, on hover
  $("p2p-undo").title = `Undo (${mac ? "⌘Z" : "Ctrl+Z"})`;
  $("p2p-redo").title = `Redo (${mac ? "⇧⌘Z" : "Ctrl+Y"})`;
  // ⌘Z / Ctrl+Z undoes; ⇧⌘Z / Ctrl+Shift+Z / Ctrl+Y redoes
  addEventListener("keydown", (e) => {
    if (!mine() || !(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase(), back = k === "z" && !e.shiftKey, again = (k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey && !mac);
    if (!back && !again) return;
    if (document.querySelector("dialog[open]") || e.target.closest?.("input, textarea")) return;
    e.preventDefault();
    if (back) undo();
    else redo();
  });

  // Favourites keep the line, distance, uncertain paths and heights, like
  // any route (accounts.js), so A to B routes sit with loops and GPS art.
  // The chart's heights are too many to keep (up to 600: firestore.rules
  // takes 400), so they're saved cut down to about 200, as loops' come;
  // the climb was counted on all of them.
  // ----- favourite -----
  // A route you make is more like a document than a found loop: once
  // hearted, the route on screen is that favourite, and every change
  // (a point, Undo, Lap) is saved to it a moment later, so the heart stays
  // filled (the user, 2026-11-21). Unhearting removes it; Clear starts a
  // new route, not saved until hearted. Its id is its own, not its line's,
  // as the line changes.
  // It keeps its waypoints (as places along its line) and each leg's
  // routing, so it can be edited again as it was (2026-11-26). Edit keeps
  // the kind of the route it was given (a loop that no longer closes is A
  // to B now), and GPS art its shape's name.
  const favouriteOf = (r, shrink = shrinkProfile) => ({
    ...(kindNow() !== "unknown" && { kind: kindNow() }), raw: r.raw, distance: r.distance, ...(r.surface && { surface: r.surface }),
    ...(r.elevation && { ...shrink(r.elevation, r.elevationStep), climb: r.climb }),
    ...(session.shape && { shape: session.shape }),
    ...(session.link && { id: session.link }),
    ...waypointsOf(),
  });
  // "unknown": a favourite saved before kinds were (it stays without one)
  const kindNow = () => (session.kind === "loop" && route && !route.loopClosed ? "p2p" : session.kind ?? "p2p");
  function waypointsOf(legs = state.legs) {
    let at = 0;
    const wp = [0];
    for (const leg of legs) wp.push((at += leg.points.length - 1));
    return { wp, legs: legs.map(legCode) };
  }
  // A leg's routing as kept: "pleasant", "shortest" or "freehand", "+climb"
  // with Minimise climb, "+soft" with Minimise soft ground (2026-11-30), "~"
  // when its line isn't routed end to end (a joined or edited one), "!"
  // when its parts were routed different ways, "?" when its routing was
  // never chosen (presumed, 2026-12-14; a mixed one is presumed too, as
  // its "!" says). Kept before "?" was, an Edit leg never routed again is
  // "shortest~", as a joined A to B one is: they can't be told apart, so
  // it's taken as chosen.
  const legCode = (l) => {
    const free = l.routing === "freehand";
    return `${l.routing}${l.minimiseClimb && !free ? "+climb" : ""}${l.minimiseSoft && !free ? "+soft" : ""}${l.joined ? "~" : ""}${l.mixed ? "!" : ""}${l.presumed && !l.mixed ? "?" : ""}`;
  };
  function legOf(code) {
    const m = /^(pleasant|shortest|freehand)(\+climb)?(\+soft)?(~)?(!)?(\?)?$/.exec(code ?? "");
    return m ? { routing: m[1], minimiseClimb: !!m[2], minimiseSoft: !!m[3], joined: !!m[4], mixed: !!m[5], presumed: !!(m[5] || m[6]) } : null;
  }
  const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  // Saved: hearted, and still in favourites (it may have been removed in
  // the favourites list since; then it isn't brought back).
  const isSaved = () => !!route && !!session.link && opts.favourites.has(favouriteOf(route));
  function syncHeart() {
    if (!mine()) return;
    const on = isSaved();
    $("p2p-fav").classList.toggle("on", on);
    $("p2p-fav").setAttribute("aria-pressed", on);
  }
  opts.favourites.onChange(syncHeart);
  // The bookmark saves the route and opens the save sheet (js/saved.js);
  // filled, it opens the sheet to move it to a list or remove it, and
  // removing it here stops the route following it (no Undo: the route on
  // screen is no longer that saved one).
  $("p2p-fav").addEventListener("click", own(() => {
    if (!route) return;
    // follows: the sheet says changes from now on save to it (the user, 2026-12-13)
    if (isSaved()) return opts.favourites.sheet(favouriteOf(route), { remove: unsave, follows: true });
    // favourites hold routes up to 1,050 km (firestore.rules); A to B can go further
    if (route.distance > MAX_SAVED_M) return toast(TOO_LONG);
    session.link = newId();
    tooLongSaid = false;
    opts.favourites.bookmark(favouriteOf(route), { follows: true });
  }));
  function unsave() {
    if (!isSaved()) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    const fav = favouriteOf(route);
    session.link = null;
    opts.favourites.remove(fav, { undo: false });
  }
  const TOO_LONG = `Saved routes can be up to ${(MAX_SAVED_M / 1000).toLocaleString("en-GB")} km for now. Export it as a GPX instead?`;

  // Changes reach the favourite SAVE_AFTER_MS after the last, so quick taps
  // make one write; before Clear, leaving the mode or the page, at once.
  const SAVE_AFTER_MS = 1500;
  let saveTimer = 0;
  let tooLongSaid = false; // said once that a change made it too long to save
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = isSaved() ? setTimeout(saveNow, SAVE_AFTER_MS) : 0;
  }
  function flushSave() {
    if (saveTimer) saveNow();
  }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!isSaved()) return;
    if (route.distance > MAX_SAVED_M) {
      if (!tooLongSaid) toast(`Saved routes can be up to ${(MAX_SAVED_M / 1000).toLocaleString("en-GB")} km, so yours stays as it was. Export this one as a GPX?`);
      tooLongSaid = true;
      return;
    }
    tooLongSaid = false;
    // Edit's card offers this saved route again after a Clear: as it's saved now
    const offered = !!offer && savedOf(offer) === session.link;
    // A favourite hearted in Loop, GPS art or the viewer has an id made from
    // its line, so Loop would still find it by the line it no longer has
    // (its heart filled, unhearting it there deleting the edited one): on its
    // first change, it moves to an id of its own (the user, 2026-11-29), as
    // A to B favourites have, keeping its place in the list. If that fails,
    // it keeps its old id and the next change tries again.
    if (opts.favourites.madeFromLine(session.link)) {
      const s = session, from = s.link, to = newId();
      s.link = to;
      const fav = favouriteOf(route);
      const moved = opts.favourites.move(from, fav);
      if (offered) offerSaved(fav);
      moved.then((ok) => {
        if (ok || s.link !== to) return;
        s.link = from;
        if (offer?.route.id === to) offerSaved({ raw: fav.raw, id: from });
        syncHeart();
        if (EDIT && mine() && !state.points.length) renderOffer();
      });
      return;
    }
    const fav = favouriteOf(route);
    opts.favourites.update(fav);
    if (offered) offerSaved(fav);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushSave();
  });

  $("p2p-export").addEventListener("click", own(() => {
    if (!route) return;
    if (state.cuts.size) return opts.exportCut?.(cutRoute()); // in pieces
    const kind = kindNow();
    const points = route.raw.map(([lon, lat]) => [lat, lon]);
    opts.exportRoute?.({
      kind,
      distance: route.distance,
      points,
      ...(session.shape && { shape: session.shape }),
      // a saved route being edited is that route (its name for the export: export.js)
      share: { ...(session.link && { id: session.link }), kind, ...(session.shape && { shape: session.shape }), raw: route.raw, distance: route.distance, ...(route.surface && { surface: route.surface }), ...(route.elevation && { ...shrinkProfile(route.elevation, route.elevationStep), climb: route.climb }) }, // for Copy link, as favourites keep it
      ...(route.elevation && { heights: heightsAt(route, points), climb: route.climb }),
    });
  }));

  // ----- Edit -----
  // The Edit mode's own (the user, 2026-11-26; ROADMAP "Edit mode"): it's
  // A to B for a route it's given. Coming in with a route on screen (a
  // loop, a favourite, GPS art), it offers that or a GPX file; with none,
  // a GPX file. It resumes what it was editing; Clear empties it and the
  // choice comes back. A saved route is edited in place (saved as it
  // changes), wherever it was opened from: Saved, or Loop, GPS art or a
  // shared link once it's saved (2026-12-13, the user: a loop saved in Loop
  // came here as a copy, its bookmark empty, and saving it made a second
  // one). Edit a copy duplicates it in Saved first and edits the copy. A
  // route not saved, or a GPX file (but a saved route's own, which is
  // offered as that route: openGpx), is a copy held here until saved, gone
  // on reload, and never changes what Loop or GPS art show. The card says
  // which (the user, 2026-12-13: editing in place came as a surprise).
  let offer = null; // { route, kind: "loop" | "art" | "favourite" | "shared", uploaded: it came as a GPX file, edited: a saved one changed here }
  // the saved route the offer is (its id), or null
  const savedOf = (o) => opts.favourites.idOf?.(o.route) ?? null;
  // The saved route on offer was changed here (saveNow): it's offered as it
  // is now, saved route fav (its id and line). Until 2026-12-27 the card
  // kept it as it was on coming into Edit, so after a Clear, Edit this
  // route opened the old line, and the next change saved that over the edits.
  function offerSaved(fav) {
    const now = opts.favourites.routeOf?.(fav);
    if (now) offer = { ...now, kind: "favourite", edited: true }; // its places looked up when the card shows
  }
  const MAX_GPX_M = 1000000; // the longest GPX taken (2026-11-30, the user: trying 1,000 km; it was 100)
  const MAX_GPX_BYTES = 50e6; // and the biggest file (a 1,000 km recording, a point a second: ~31 MB)
  const MAX_GPX_POINTS = 20000; // a file's line is simplified to at most this many points, to draw quickly
  const HEIGHTS_WAIT_MS = 8000; // how long a file without heights waits for ours
  const MIN_GPX_M = 50; // and the shortest
  // Edit's choice says what you were looking at (the user, 2026-11-29):
  // its name highlighted (Loop #03, Favourite #37, GPS art's shape) and a
  // line with its distance and where it starts (and finishes, when that's
  // elsewhere), places named as the route list and export dialog name them.
  // Under it, what editing will do to it: the saved route itself, with Edit
  // a copy, or a new route to save or export (SAVED_FATE, UNSAVED_FATE).
  function renderOffer() {
    const has = !!offer;
    $("edit-this").hidden = $("edit-or").hidden = $("edit-name").hidden = $("edit-fate").hidden = !has;
    $("edit-copy").hidden = !has || !savedOf(offer);
    if (has) $("edit-fate").textContent = savedOf(offer) ? SAVED_FATE : UNSAVED_FATE;
    $("edit-upload").classList.toggle("btn-primary", !has); // one primary in the card
    $("edit-upload").classList.toggle("btn-secondary", has);
    $("edit-back").hidden = !undos.length; // after a Clear: back to the route
    $("edit-title").textContent = !has ? "Edit a route" : offer.edited ? "You were editing" : offer.uploaded ? "You uploaded" : "You were looking at";
    if (!has) {
      $("edit-note").textContent = `Upload a GPX file (up to ${(MAX_GPX_M / 1000).toLocaleString("en-GB")} km), or come here from a loop, a saved route or GPS art to edit it.`;
      return;
    }
    if (!offer.places) lookUpPlaces(offer);
    const { route: r, kind, places } = offer;
    const k = ownKind(offer);
    const shape = r.shape ? r.shape[0].toUpperCase() + r.shape.slice(1) : "";
    $("edit-name").textContent = offerName(offer);
    const dist = `${(r.distance / 1000).toFixed(2)} km`;
    const what = k === "art" ? [kind !== "art" && shape, "GPS art", dist].filter(Boolean).join(", ")
      : kind === "loop" ? dist : `${dist} ${{ loop: "loop", p2p: "A to B route" }[k] ?? "route"}`;
    const where = !places.start ? "" : places.open
      ? `starting at ${places.start}${places.finish ? ` and finishing at ${places.finish}` : ""}`
      : `starting from ${places.start}`;
    $("edit-note").textContent = where ? `${what}, ${where}` : what;
  }
  // The places the route on offer starts and finishes, known at once if
  // looked up before, else asked for (once per route on offer).
  function lookUpPlaces(o) {
    const raw = o.route.raw, start = raw[0], finish = raw.at(-1);
    const open = segLength(start, finish) > 50;
    o.places = { open, start: opts.knownPlace?.([start[1], start[0]]) || "", finish: open ? opts.knownPlace?.([finish[1], finish[0]]) || "" : "" };
    const ask = (key, [lon, lat]) => opts.placeOf?.([lat, lon]).then((name) => {
      if (!name || offer !== o) return;
      o.places[key] = name;
      if (mine() && !state.points.length) renderOffer();
    });
    if (!o.places.start) ask("start", start);
    if (open && !o.places.finish) ask("finish", finish);
  }
  if (EDIT) {
    $("edit-this").addEventListener("click", own(() => offer && editRoute(offer)));
    // Edit a copy: the saved route on offer duplicated in Saved (just after
    // it, in its list), and the copy edited in place, the original left as
    // it is
    $("edit-copy").addEventListener("click", own(async () => {
      const o = offer, btn = $("edit-copy");
      if (!o || btn.getAttribute("aria-busy") === "true") return;
      copyBusy(btn, true);
      const id = await opts.favourites.duplicate(o.route); // null: the toast said why
      copyBusy(btn, false);
      if (id && offer === o && mine() && !state.points.length) editRoute(o, { copyId: id });
    }));
    // the offer turning saved or not (signed in, saved or removed elsewhere)
    opts.favourites.onChange(() => { if (mine() && !state.points.length) renderOffer(); });
    // Back, after a Clear: the route as it was (Undo), framed as when it was
    // opened
    $("edit-back").addEventListener("click", own(() => {
      frameNext = true;
      undo();
      frameNext = false;
    }));
    $("edit-upload").addEventListener("click", own(() => $("edit-file").click()));
    $("edit-file").addEventListener("change", own(async (e) => {
      const file = e.target.files?.[0];
      e.target.value = ""; // the same file can be chosen again
      if (file) await openGpx(file);
    }));
  }
  // copyId: Edit a copy's, the copy just made in Saved, which is edited in
  // place instead of the route on offer.
  function editRoute(o, { copyId = null } = {}) {
    const { route: r } = o;
    // A saved route, from any mode, is that saved route here, saved as it
    // changes (its bookmark filled, as it was where it came from).
    const link = copyId ?? savedOf(o);
    // Every leg Shortest, so moving a point re-routes it as Shortest (the
    // user, 2026-11-29): loops were Pleasant until then, and a nudge could
    // change a 5 km loop by 3 km, as Pleasant between two points needn't
    // follow the line the loop router drew. GPS art hugs its shape anyway.
    // title: what it was, for the Edit button's question (js/editbutton.js)
    load(r, { routing: "shortest", kind: ownKind(o), link, shape: r.shape ?? null, title: copyId ? `Copy of ${offerName(o)}` : offerName(o) });
  }
  // A GPX file's track (or its route points), segments end to end, with
  // heights where every point has one; up to MAX_GPX_M. Read here, sent
  // nowhere.
  // A GPX file, read in the browser: its track (or route), at most
  // MAX_GPX_M long, simplified as little as it can be to MAX_GPX_POINTS,
  // with the file's own heights where every point has one, or else ours
  // along it (/heights), if they come within HEIGHTS_WAIT_MS (2026-11-30,
  // the user: up to 1,000 km, heights fetched when the file has none).
  async function openGpx(file) {
    if (file.size > MAX_GPX_BYTES) return toast("That file's too big for a GPX route.");
    const btn = $("edit-upload"), label = btn.innerHTML;
    btn.setAttribute("aria-busy", "true");
    btn.innerHTML = `<span class="spin" aria-hidden="true"></span>Opening…`;
    try {
      let text;
      try {
        text = await file.text();
      } catch {
        return toast("Couldn't read that file.");
      }
      const { raw, ele } = readGpx(text);
      text = null;
      if (raw.length < 2) return toast("No route in that file: it needs a GPX track or route.");
      // A saved route's own file, exported here: the points are the ones it's
      // saved by, so it's known by its line, as a shared link's is, before
      // the line is simplified. It's offered as that saved route (its
      // waypoints and all), to edit or copy, as anywhere else (2026-12-27,
      // the user: it opened as a new route, its bookmark empty).
      const own = opts.favourites.routeOf?.({ raw });
      if (own) {
        if (!mine()) return; // left Edit meanwhile
        offer = { ...own, kind: "favourite", uploaded: true };
        lookUpPlaces(offer);
        renderOffer();
        return $("edit-this").focus({ preventScroll: true });
      }
      // a watch's track has a point every second or so, and wanders a few
      // metres: kept to those that shape it, within 2 m, or more where that
      // leaves too many to draw quickly (a long recording: 5 m or more)
      let kept;
      for (const tol of [2, 5, 10, 20, 40]) {
        kept = keptIndices(raw, tol);
        if (kept.length <= MAX_GPX_POINTS) break;
      }
      const line = kept.map((i) => raw[i]);
      // measured as Edit will show it: a track's wandering point to point
      // adds length that isn't run (a test recording read 1,237 km for 994)
      const length = lineLength(line);
      if (length > MAX_GPX_M) return toast(`That route is ${Math.round(length / 1000)} km, and Edit takes routes up to ${(MAX_GPX_M / 1000).toLocaleString("en-GB")} km.`, 6000);
      // a few points on one spot isn't a route (2026-11-26: it came in as 0.00 km)
      if (length < MIN_GPX_M) return toast(`That route is only ${Math.round(length)} m long, too short to edit.`);
      // heights only where every point has one that could be on Earth (a 99,999 m spike would flatten the chart)
      const fileHeights = ele.every((h) => Number.isFinite(h) && h > -450 && h < 9000) ? kept.map((i) => ele[i]) : null;
      const ours = fileHeights ? null : await heightsAlong(line, HEIGHTS_WAIT_MS);
      if (!mine()) return; // left Edit meanwhile
      const title = file.name.replace(/\.gpx$/i, "").trim() || "Your GPX file"; // as you'd know it
      load({ raw: line, ...(fileHeights ? { ele: fileHeights } : ours ?? {}) }, { routing: "shortest", kind: "p2p", gpx: true, title });
    } finally {
      btn.removeAttribute("aria-busy");
      btn.innerHTML = label;
    }
  }
  // The points of a GPX file's tracks (or, without any, its routes) as
  // [lon, lat], and each one's height (NaN where it has none). Scanned as
  // text rather than parsed as a document: a 31 MB recording (a point a
  // second for 1,000 km) took 3 s to parse as XML, and a lot of memory.
  // Tags with a namespace prefix (<gpx:trkpt>, rare) are read by a slower
  // pattern, if the plain scan finds none.
  function readGpx(text) {
    const num = (attrs, name) => parseFloat(attrs.match(name === "lat" ? /\blat\s*=\s*["']([^"']*)/ : /\blon\s*=\s*["']([^"']*)/)?.[1]);
    for (const tag of ["trkpt", "rtept"]) {
      const raw = [], ele = [], open = `<${tag}`, close = `</${tag}`;
      for (let i = text.indexOf(open); i >= 0; i = text.indexOf(open, i + 1)) {
        const c = text.charCodeAt(i + open.length); // "<trkpt " or "<trkpt>", not "<trkptx"
        if (!(c === 32 || c === 9 || c === 10 || c === 13 || c === 47 || c === 62)) continue;
        const end = text.indexOf(">", i);
        if (end < 0) break;
        const attrs = text.slice(i + open.length, end);
        const lat = num(attrs, "lat"), lon = num(attrs, "lon");
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
        let h = NaN;
        if (text.charCodeAt(end - 1) !== 47) { // not <trkpt … />: its height, if it has one, before its end
          const stop = text.indexOf(close, end);
          // looked for inside the point only: searching on from it, a file
          // without heights was searched to its end for every point (a
          // 26 MB one never finished; 2026-11-30)
          const inner = stop > 0 ? text.slice(end, stop) : "", e = inner.indexOf("<ele");
          if (e >= 0) {
            const from = inner.indexOf(">", e) + 1;
            h = parseFloat(inner.slice(from, inner.indexOf("<", from)));
          }
          if (stop > 0) i = stop;
        }
        raw.push([lon, lat]);
        ele.push(h);
      }
      if (raw.length) return { raw, ele };
    }
    // with a namespace prefix
    const raw = [], ele = [];
    for (const tag of ["trkpt", "rtept"]) {
      const re = new RegExp(`<[\\w-]+:${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</[\\w-]+:${tag}\\s*>)`, "g");
      for (const m of text.matchAll(re)) {
        const lat = num(m[1], "lat"), lon = num(m[1], "lon");
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
        const e = m[2] && m[2].match(/<(?:[\w-]+:)?ele\s*>([^<]*)</);
        raw.push([lon, lat]);
        ele.push(e ? parseFloat(e[1]) : NaN);
      }
      if (raw.length) break;
    }
    return { raw, ele };
  }
  // Route r ({ raw, and maybe elevation and elevationStep, or ele, a
  // height for each point; surface (js/surface.js); wp and legs, the
  // waypoints and leg routings a favourite kept}) as points and legs. The
  // line stays exactly as it was: its legs are cut from it (as joined
  // legs: a leg's lit chip, or moving one of its points, routes it), with
  // a few waypoints evenly along it, unless it kept its own. routing: the
  // legs'. gpx: the line may be off the paths. An Undo step (back to the
  // choice).
  function load(r, { routing, kind, link = null, shape = null, gpx = false, title = null }) {
    const raw = r.raw.map(([lon, lat]) => [lon, lat]);
    if (raw.length < 2) return toast("That route has no line to edit.");
    const cum = [0];
    for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + segLength(raw[i - 1], raw[i]));
    const closed = segLength(raw[0], raw.at(-1)) < 5;
    const kept = keptWaypoints(r, raw.length);
    const idx = kept?.wp ?? spread(cum, closed);
    const heightAt = heightsFrom(r, cum);
    const spans = r.surface?.spans ?? null;
    const points = idx.map((i) => raw[i]);
    if (closed) points[points.length - 1] = points[0]; // it ends at its start: the same point
    const legs = idx.slice(1).map((b, k) => {
      const a = idx[k], code = kept ? legOf(kept.legs[k]) : null;
      const length = cum[b] - cum[a], n = Math.max(2, Math.round(length / HEIGHT_STEP_M) + 1);
      const leg = {
        routing: code?.routing ?? routing, minimiseClimb: code?.minimiseClimb ?? false, minimiseSoft: code?.minimiseSoft ?? false,
        points: raw.slice(a, b + 1),
        elevation: heightAt && Array.from({ length: n }, (_, j) => heightAt(cum[a] + (j / (n - 1)) * length)),
        surface: spans && spans.filter(([sp, e]) => e > a && sp < b).map(([sp, e, g]) => [Math.max(sp, a) - a, Math.min(e, b) - a, g]),
        joined: code ? code.joined : true, mixed: code?.mixed ?? false,
        presumed: code ? code.presumed : true, // cut from the line: its routing never chosen
      };
      if (leg.joined) Object.assign(leg, { startFree: gpx, freeEnd: gpx });
      return leg;
    });
    // a re-route as Last leg goes as a tap's would
    legs.forEach((l, k) => {
      l.tap = { from: points[k], to: points[k + 1], join: k === 0 ? gpx || l.routing === "freehand" : endFree(legs[k - 1]), reach: reachAt(points[k + 1]) };
    });
    if (gpx) placedFree.add(points[0]);
    // Framed as Focus frames it, once the panel has grown (the user,
    // 2026-11-29; that morning it had stayed put, framing only a GPX file
    // or a route off screen, and those before the panel grew, so it covered
    // some of the route)
    frameNext = true;
    commit(points, legs, { link, kind, shape, title, ...(!heightAt && { noHeights: true }) });
    frameNext = false;
    // a favourite opened isn't saved again until it's changed
    clearTimeout(saveTimer);
    saveTimer = 0;
    const parts = legs.map((l, k) => ({ points: l.points, a: idx[k] }));
    if (!spans) lookUpSurface(raw, parts);
    // Heights 5 m apart, as A to B's legs have, for the chart and the climb:
    // looked up for a route without, and for one with only a kept profile
    // (about 200 heights), whose climb came out lower than the same route's
    // anywhere else (2026-12-03: a 26 km favourite, 63 m here and 105 m in
    // the viewer). A GPX file keeps its own.
    const coarse = Array.isArray(r.elevation) && r.elevationStep > 2 * HEIGHT_STEP_M;
    if (!heightAt || coarse) lookUpHeights(raw, cum, parts, session, coarse);
  }
  // A route opened without a surface (a GPX file; a favourite, loop or GPS
  // art kept before surfaces were): looked up along its line (POST
  // /surface), after it's on screen, as it can take a second or two on a
  // long one. Its legs, as they were cut from it (parts: { points, a, the
  // index of their first point in raw }), get their share, wherever they
  // still are (on screen, or in Undo and Redo: legs are replaced, never
  // changed, so one still there has the same points). Not an Undo step.
  async function lookUpSurface(raw, parts) {
    surfaceLooking = true;
    if (mine()) renderSurfaceInfo();
    const got = await surfaceAlong(raw);
    surfaceLooking = false;
    const share = new Map();
    if (got) {
      for (const { points, a } of parts) {
        const b = a + points.length - 1;
        share.set(points, got.spans.filter(([sp, e]) => e > a && sp < b).map(([sp, e, g]) => [Math.max(sp, a) - a, Math.min(e, b) - a, g]));
      }
    }
    const fill = (legs) => legs.some((l) => share.has(l.points) && !l.surface) ? legs.map((l) => share.has(l.points) && !l.surface ? { ...l, surface: share.get(l.points) } : l) : legs;
    const before = state.legs;
    state.legs = fill(state.legs);
    for (const e of [...undos, ...redos]) e.legs = fill(e.legs);
    if (state.legs !== before) {
      render({ save: false }); // drawn again, dashed where soft
      keepFound();
    } else if (mine()) renderSurfaceInfo();
  }
  // Heights for a route opened without them (a favourite or GPS art kept
  // before they were; a GPX file whose heights didn't come in time), looked
  // up the same way (js/routeinfo.js; 2026-12-03, the user: the same
  // everywhere). Its legs get theirs as lookUpSurface's get their surface
  // (replace: over the coarse ones it opened with, too); the chart shows
  // once every leg on screen has heights (s: the session it was opened
  // in), not for bits of a route changed meanwhile. Not an Undo step.
  async function lookUpHeights(raw, cum, parts, s, replace = false) {
    const got = await heightsAlong(raw);
    if (!got) return;
    const heightAt = heightsFrom(got, cum);
    const share = new Map();
    for (const { points, a } of parts) {
      const b = a + points.length - 1, length = cum[b] - cum[a], n = Math.max(2, Math.round(length / HEIGHT_STEP_M) + 1);
      share.set(points, Array.from({ length: n }, (_, j) => heightAt(cum[a] + (j / (n - 1)) * length)));
    }
    const wants = (l) => share.has(l.points) && (replace || !l.elevation) && l.elevation !== share.get(l.points);
    const fill = (legs) => legs.some(wants) ? legs.map((l) => wants(l) ? { ...l, elevation: share.get(l.points) } : l) : legs;
    state.legs = fill(state.legs);
    for (const e of [...undos, ...redos]) e.legs = fill(e.legs);
    if (session === s && state.legs.every((l) => l.elevation)) delete s.noHeights;
    render({ save: false });
    keepFound();
  }
  // What was looked up for a favourite opened without it, kept in it
  // (account.js keepInfo): not a change, so the favourite isn't moved or
  // rewritten, only given what it lacked.
  function keepFound() {
    if (route && isSaved()) opts.favourites.keepInfo?.(favouriteOf(route));
  }
  // The waypoints a favourite kept (places along its line, wp, and its legs'
  // routings, legs), if they fit its line of n points; else null.
  function keptWaypoints(r, n) {
    const { wp, legs } = r;
    if (!Array.isArray(wp) || !Array.isArray(legs) || wp.length < 2 || legs.length !== wp.length - 1) return null;
    if (wp[0] !== 0 || wp.at(-1) !== n - 1 || wp.some((i, k) => !Number.isInteger(i) || (k && i <= wp[k - 1]))) return null;
    return legs.every((c) => legOf(c)) ? { wp, legs } : null;
  }
  // A few waypoints evenly along a line (cum: metres to each point): about
  // one every 2 km, at least 3 legs round a loop (2 otherwise), at most 10
  // (the user: it's the user's job to add the precise ones they want); but
  // on a long one (a GPX file up to 1,000 km) enough that no leg is longer
  // than SPREAD_MAX_LEG_M, so each can still be routed again (legs go up
  // to MAX_LEG_M in a straight line).
  const SPREAD_MAX_LEG_M = 15000;
  function spread(cum, closed) {
    const total = cum.at(-1), n = cum.length;
    const count = Math.max(closed ? 3 : 2, Math.min(10, Math.round(total / 2000)), Math.ceil(total / SPREAD_MAX_LEG_M));
    const idx = [0];
    let i = 0;
    for (let k = 1; k < count; k++) {
      const want = (k * total) / count;
      while (i < n - 2 && cum[i + 1] <= want) i++;
      const j = want - cum[i] > cum[i + 1] - want ? i + 1 : i;
      if (j > idx.at(-1) && j < n - 1) idx.push(j);
    }
    idx.push(n - 1);
    return idx;
  }
  // The route's height d metres along it (cum: metres to each point), from
  // its profile (evenly spaced over it) or a height for each point; null
  // without heights.
  function heightsFrom(r, cum) {
    const total = cum.at(-1) || 1;
    const lerp = (hs, f) => {
      const i = Math.max(0, Math.min(Math.floor(f), hs.length - 2)), t = Math.max(0, Math.min(1, f - i));
      return hs[i] + t * (hs[i + 1] - hs[i]);
    };
    if (Array.isArray(r.elevation) && r.elevation.length > 1) return (d) => lerp(r.elevation, (d / total) * (r.elevation.length - 1));
    if (Array.isArray(r.ele) && r.ele.length === cum.length) {
      return (d) => {
        let lo = 0, hi = cum.length - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (cum[mid] <= d) lo = mid;
          else hi = mid;
        }
        return lerp(r.ele, lo + (cum[hi] > cum[lo] ? (d - cum[lo]) / (cum[hi] - cum[lo]) : 0));
      };
    }
    return null;
  }

  // ----- switching modes -----
  // Loop mode's route stays as it was, out of sight while this one shows.
  // Edit: what was on screen in the mode it's coming from, taken before
  // that mode leaves (js/modes.js prepare)
  function prepare(from) {
    if (!EDIT) return;
    offer = opts.routeOnScreen?.(from) ?? null;
    if (offer) lookUpPlaces(offer);
  }
  function enter() {
    warm();
    ready.then(() => setSourceVisible(map, "route", false));
    routeShown = body.classList.contains("p2p-has-route"); // the panel as the other copy left it
    renderChoices();
    // coming back isn't a change: until 2026-12-03 it saved a hearted route
    // again, which moved a Loop or GPS art favourite to an id of its own
    render({ save: false });
  }
  function leave() {
    showHelp(false);
    showSettings(false);
    flushSave();
    drag.cancel();
    ready.then(() => {
      setSourceVisible(map, "route", true);
      map.getSource(SRC).setData(EMPTY);
      map.getSource(DRAG).setData(EMPTY);
    });
    for (const m of markers) m.remove();
    markers = [];
    markPoint(null);
    closeMenu();
  }

  renderChoices();
  render();

  // Empty, coming back leaves the map where it is, rather than going back
  // to where it was last: Edit's choice showing (the user, 2026-11-29: it
  // jumped away from the route you'd come to edit), and A to B with no
  // points, like Loop (2026-11-30).
  // For the Edit button in the other modes (js/editbutton.js): whether
  // Edit holds a route, what it is (its name when it was opened, its
  // distance, whether it's saved), and opening what was on offer, as
  // Edit this route does, without the choice.
  const holding = () => state.points.length > 0;
  // its title: a saved route's own name as it is now (renamed meanwhile, from Export), or what it was offered as
  const heldRoute = () => holding() && { title: (isSaved() && opts.favourites.nameOf?.(favouriteOf(route))) || session.title || "Your route", distance: route?.distance ?? 0, saved: isSaved() };
  // copyId: the copy the Edit button's Edit a copy made of it
  const openOffer = ({ copyId = null } = {}) => offer && editRoute(offer, { copyId });

  return { enter, leave, prepare, canFocus, focus, keepsView: holding, holding, heldRoute, openOffer };
}
