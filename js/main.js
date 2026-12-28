// Puts the page together: the map and its shared controls, the modes and
// the shelf that switches them, and accounts.

import { createAccount } from "./account.js";
import { createArtMode } from "./art.js";
import { createEditButton } from "./editbutton.js";
import { createExport } from "./export.js";
import { createLoopMode } from "./loop.js";
import { createMap, addCredits, addLocate, addSatellite, placeMapTools } from "./map.js";
import { ATTRIBUTION, buildStyle, FIRST_LABEL } from "./mapstyle.js";
import { registerMode, createModeBar, setMode, currentMode, focusMode } from "./modes.js";
import { createP2PMode } from "./p2p.js";
import { createPanelSwipe } from "./panel.js";
import { createSaved } from "./saved.js";
import { createListExport } from "./listexport.js";
import { createListShare } from "./listshare.js";
import { createShare } from "./share.js";

// Route: lime line on a soft lime-tinted band. Both are solid at normal
// zooms, so overlapping bits can't stack into bright blobs.
const W = (lo, hi) => ["interpolate", ["linear"], ["zoom"], 11, lo, 16, hi];
const layout = { "line-cap": "round", "line-join": "round" };
// Zoomed right in, the line turns see-through and the glow goes, so the
// path or street underneath shows (2026-11-11). Opacity by zoom:
const FADE = ["interpolate", ["linear"], ["zoom"], 15, 1, 16.3, 0.35];
const GLOW = ["interpolate", ["linear"], ["zoom"], 15, 1, 16, 0];
// Which way the route runs (the user, 2026-11-29): small chevrons along
// the line (js/mapicons.js "routearrow"), in every mode, fading in from
// ARROWS_FROM, as zoomed out they'd only clutter it; faint, so the route
// stays what you see. filter: the features to put them on; dimmed: the
// features have a "dim" property (A to B), and dimmed lines get fainter
// arrows. Drawn above the line, under the map's labels.
const ARROWS_FROM = 14.8, ARROW_OPACITY = 0.75;
function arrowLayer(id, source, filter = null, dimmed = false) {
  const strength = dimmed ? ["case", ["get", "dim"], 0.25, ARROW_OPACITY] : ARROW_OPACITY;
  return {
    id, type: "symbol", source, minzoom: ARROWS_FROM, ...(filter && { filter }),
    layout: {
      "symbol-placement": "line", "symbol-spacing": 110, "icon-image": "routearrow@14",
      "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true, "icon-padding": 0,
    },
    paint: { "icon-opacity": ["interpolate", ["linear"], ["zoom"], ARROWS_FROM, 0, ARROWS_FROM + 0.6, strength] },
  };
}

const desktop = matchMedia("(min-width: 900px)");

// On phones, Regent's Park sits in the gap between the header and the controls.
const PHONE_VIEW = { center: [-0.15469, 51.52846], zoom: 13.4 };
// The installed app shows its icon on a splash screen while opening. This view
// puts the park exactly over the route in the icon, so one turns into the other.
// Measured on a Pixel 9a; the splash icon is a fixed size in CSS pixels.
const ICON_VIEW = { center: [-0.15454, 51.52975], zoom: 12.41 };
const installed = matchMedia("(display-mode: standalone)").matches;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ----- the map, shared by every mode -----
const { map, ready } = createMap({
  style: buildStyle(),
  ...(desktop.matches ? {} : { view: PHONE_VIEW, openFrom: installed && !calm ? ICON_VIEW : null }),
});


// The map's credits, and the heights' (their full statements are on the
// privacy page).
const CREDITS = `${ATTRIBUTION} · Heights: <a href="./privacy/#data" target="_blank" rel="noopener">Copernicus, Environment Agency</a>`;
const credits = addCredits(CREDITS);
addLocate(map);
addSatellite(map, ready, credits, CREDITS);
placeMapTools();
createPanelSwipe(); // phones: swipe the panel down out of the way, up again

// Room to leave round a route on screen, for every mode: clear of the top
// bar and the panel (on laptops, beside it), and of the route list on the
// right where list is set, while it's out (offsetWidth ignores its slide-in;
// out of sight, as when Focus centres a start, it leaves no gap). over: more
// things floating above the panel on phones, such as A to B's Undo and
// Clear, that the route should stay clear of too.
function routePadding({ list = false, over = null } = {}) {
  return () => {
    const top = document.querySelector(".hud-top").getBoundingClientRect();
    const deck = document.querySelector(".deck").getBoundingClientRect();
    if (desktop.matches) {
      const out = list && document.body.classList.contains("show-results");
      const listW = out ? document.querySelector(".list").offsetWidth : 0; // none for a shared link's route
      // room for what sits in the bottom-right corner: A to B's and Edit's
      // Undo, Redo and Clear, the other modes' Edit button (2026-12-07)
      return { top: 60, bottom: 90, left: deck.right + 40, right: listW ? listW + 40 : 60 };
    }
    const floor = floorOf(deck, over);
    // Clear of the round buttons standing above the panel on the left
    // (Satellite, My location, Focus), so a start there isn't hidden under
    // them (2026-11-26, the user); 16px leaves room for the start's dot.
    // Ones hidden for want of room on a short screen (js/map.js
    // placeMapTools) don't count. Ones hidden under the open route list
    // do: picking a route frames it before the list closes and they return.
    const NO_ROOM = { satellite: "no-sat-btn", locate: "no-locate-btn", focus: "no-focus-btn" };
    let left = 30;
    for (const b of document.querySelectorAll(".deck .locate-btn")) {
      if (!document.body.classList.contains(NO_ROOM[b.id])) left = Math.max(left, b.getBoundingClientRect().right + 16);
    }
    return { top: top.bottom + 30, left, right: 30, bottom: innerHeight - floor + 30 };
  };
}

// On phones, the top of the panel, or of whatever floats above it (over).
function floorOf(deck, over) {
  let floor = deck.top;
  for (const el of over ? document.querySelectorAll(over) : []) {
    const r = el.getBoundingClientRect();
    if (r.height) floor = Math.min(floor, r.top);
  }
  return floor;
}

// The part of the map that can be seen, in its own px: not under the top
// bar or the panel (on laptops, beside it), nor on phones under over, the
// things floating above the panel. A point being dragged stays in it, and
// the map moves along near its edges (js/pointdrag.js).
function mapRoom({ over = null } = {}) {
  return () => {
    const box = map.getContainer().getBoundingClientRect();
    const deck = document.querySelector(".deck").getBoundingClientRect();
    if (desktop.matches) return { left: deck.right - box.left, top: 0, right: box.width, bottom: box.height };
    const top = document.querySelector(".hud-top").getBoundingClientRect();
    return { left: 0, top: top.bottom - box.top, right: box.width, bottom: floorOf(deck, over) - box.top };
  };
}

// ----- loop mode -----
const account = createAccount({ openFavourites: () => setMode("favourites") });
const share = createShare({ account });
const exporter = createExport({ account, share });
let saved = null; // Saved's lists, sheet and menus (js/saved.js), made once the viewer is
const app = createLoopMode(map, ready, {
  animate: true,
  // Closed from the top bar's back arrow, by signing out or by removing the
  // last one: the shelf goes back to Loop.
  onExitFavourites: () => { if (currentMode() === "favourites") setMode("loop"); },
  onShow: (_, route) => account.routeShown(route),
  // a row's bookmark (found routes), and its ⋯ in Saved
  onRouteAction: (route) => saved.bookmark(route),
  onRouteMenu: (route, button, e) => saved.onRouteMenu(route, button, e),
  onListRendered: () => saved?.listRendered(),
  // heights or a surface looked up for a route shown without them: a favourite keeps them
  onInfo: (route) => account.keepInfo(route),
  // The hearts in the route list start filled for saved routes (in favourites, all).
  isFavourite: (route) => account.isFavourite(route),
  formatIndex: (i) => String(i + 1).padStart(2, "0"),
  exportRoute: (r) => exporter.open(r),
  padding: routePadding({ list: true, over: "#edit-route" }),
  // Soft ground (js/surface.js; uncertain paths until 2026-11-30) is dashed
  // (see shapeRoute in loop.js).
  // The route draws under the map's labels and icons, so they stay readable.
  addRouteLayers(map) {
    const part = (p) => ["==", ["get", "part"], p];
    const add = (layer) => map.addLayer(layer, FIRST_LABEL);
    add({ id: "route-halo", type: "line", source: "route", layout, filter: part("all"),
      paint: { "line-color": "#4f6328", "line-width": W(6, 13), "line-blur": W(1.5, 4), "line-opacity": GLOW } });
    add({ id: "route", type: "line", source: "route", layout, filter: part("plain"),
      paint: { "line-color": "#c8ff2e", "line-width": W(2.2, 4.5), "line-opacity": FADE } });
    // Dark under the dashes, so the gaps read as gaps rather than glow.
    add({ id: "route-soft-gaps", type: "line", source: "route", layout, filter: part("soft"),
      paint: { "line-color": "#151a22", "line-width": W(2.2, 4.5), "line-opacity": GLOW } });
    add({ id: "route-soft", type: "line", source: "route", filter: part("soft"),
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: { "line-color": "#c8ff2e", "line-width": W(2.2, 4.5), "line-dasharray": [2.6, 1.8], "line-opacity": FADE } });
    // along the whole line, not its parts, so they keep their spacing where a dashed stretch starts
    add(arrowLayer("route-arrows", "route", part("all")));
  },
});

account.attach(app);
const listExport = createListExport({ account });
saved = createSaved({ account, app, listShare: createListShare({ account }), listExport });
registerMode("loop", app);

// ----- Saved mode (internally "favourites") -----
// Saved routes of every kind, so a mode of its own, the bookmark in the
// middle of the shelf, shown only when signed in. It borrows loop mode's
// route viewer, with its lists, sheet and menus from js/saved.js.
registerMode("favourites", {
  canEnter: () => account.hasFavourites(),
  enter: () => saved.enter(),
  leave: () => app.exitFavourites(),
  // Tapping the heart again while in favourites opens or closes their list.
  reselect: () => app.toggleList(),
  canFocus: () => app.canFocus(),
  focus: () => app.focus(),
  keepsView: false,
  restores: "loop",
});

// ----- a shared link's view (internally "shared") -----
// A shared route or list (js/share.js) in loop mode's route viewer, as
// Saved is, but a view of its own with no button on the shelf (2026-12-13,
// the user: it was Loop's, so it looked like Loop while tapping Loop did
// nothing and only New search left it, and whoever opens a link may never
// have used the app). Nothing on the shelf is lit; Edit and Export where
// they are, the bookmark beside Export, no New search, and map taps do
// nothing. Any mode on the shelf leaves it for good (Loop empty, the map
// where it is; Edit's choice offers the route, as from any mode); the link
// brings it back. While the link opens, the panel says so (#shared-opening).
registerMode("shared", {
  leave: () => app.clearShared(),
  canFocus: () => app.canFocus(),
  focus: () => app.focus(),
  keepsView: false,
});

// Bookmarks in the other modes save to the same Saved, with the same sheet.
const favourites = {
  bookmark: (r, how) => saved.bookmark(r, how), // GPS art's
  sheet: (r, how) => saved.openSheet(r, how), // A to B's, once saved: how.remove is its own removal
  remove: (r, how) => account.removeRoute(r, how),
  has: (r) => account.isFavourite(r), onChange: (f) => account.onFavouritesChange(f),
  idOf: (r) => account.savedIdOf(r), // the saved route r is, or null: Edit edits it in place, from any mode
  duplicate: (r) => account.duplicate(r), // Edit a copy: resolves to the copy's id, or null
  routeOf: (r) => account.savedRouteOf(r), // the saved route a GPX file's line is: Edit offers it as from Saved
  nameOf: (r) => account.nameOf(r), // a saved route's own name, as it is now
  update: (r) => account.updateFavourite(r), // A to B's, which follow their route
  keepInfo: (r) => account.keepInfo(r), // heights and a surface looked up for one shown without them (js/routeinfo.js)
  madeFromLine: (id) => account.madeFromLine(id), move: (from, r) => account.moveFavourite(from, r), // Edit's, on a first change
};

// ----- GPS art mode -----
// The route in lime like a loop. Its heart saves to the same favourites.
const artMode = createArtMode(map, ready, {
  favourites,
  exportRoute: (r) => exporter.open(r),
  padding: routePadding({ over: "#edit-route" }),
  addArtLayers(map) {
    const add = (layer) => map.addLayer(layer, FIRST_LABEL);
    add({ id: "art-halo", type: "line", source: "art", layout,
      paint: { "line-color": "#4f6328", "line-width": W(6, 13), "line-blur": W(1.5, 4), "line-opacity": GLOW } });
    add({ id: "art-route", type: "line", source: "art", layout,
      paint: { "line-color": "#c8ff2e", "line-width": W(2.2, 4.5), "line-opacity": FADE } });
    add(arrowLayer("art-arrows", "art"));
  },
});
registerMode("art", artMode);

// ----- A to B mode -----
// The route drawn like a loop's, from js/lanes.js: one line, moved sideways
// where a stretch is run more than once, so each pass is its own thinner
// line (zoomed in) or the passes bunch into one thick line (zoomed out).
// Features with more than one pass ("multi") carry their widths (w, and h
// for the halo) for the zoom they were drawn at; uncertain paths are
// dashed, as in loops.
// src: the copy's own map sources (A to B's "p2p", Edit's "edit"), and
// its layers' names start with it.
const p2pLayers = (src) => (map) => {
  const add = (layer) => map.addLayer(layer, FIRST_LABEL);
  // multi: the feature's own width at every zoom (it's redrawn when a zoom ends)
  const width = (k, lo, hi) => ["interpolate", ["linear"], ["zoom"],
    11, ["case", ["get", "multi"], ["get", k], lo], 16, ["case", ["get", "multi"], ["get", k], hi]];
  const kind = (k) => ["==", ["get", "kind"], k];
  // Zoomed right in, counted-out lanes stay nearly solid: they're thin, so
  // the street shows between them, and faded they'd be hard to count.
  // dim: the legs that aren't the last one, while Last leg lights it up
  // (2026-11-22), at about a third of their usual strength.
  const dimmed = (on, off) => ["case", ["get", "dim"], off, on];
  const fade = ["interpolate", ["linear"], ["zoom"], 15, dimmed(1, 0.35),
    16.3, ["case", ["get", "lanes"], dimmed(0.85, 0.3), dimmed(0.35, 0.15)]];
  const glow = ["interpolate", ["linear"], ["zoom"], 15, dimmed(1, 0.25), 16, 0];
  add({ id: `${src}-halo`, type: "line", source: src, layout,
    paint: { "line-color": "#4f6328", "line-width": width("h", 6, 13), "line-blur": W(1.5, 4), "line-opacity": glow } });
  add({ id: `${src}-route`, type: "line", source: src, layout, filter: kind("plain"),
    paint: { "line-color": "#c8ff2e", "line-width": width("w", 2.2, 4.5), "line-opacity": fade } });
  add({ id: `${src}-soft-gaps`, type: "line", source: src, layout, filter: kind("soft"),
    paint: { "line-color": "#151a22", "line-width": width("w", 2.2, 4.5), "line-opacity": glow } });
  add({ id: `${src}-soft`, type: "line", source: src, filter: kind("soft"),
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: { "line-color": "#c8ff2e", "line-width": width("w", 2.2, 4.5), "line-dasharray": [2.6, 1.8], "line-opacity": fade } });
  // Arrows on single lines and counted-out lanes, each pass its own way;
  // not on a band, one line for passes that may run either way
  add(arrowLayer(`${src}-arrows`, src, ["any", ["!", ["get", "multi"]], ["get", "lanes"]], true));
  // While the last point is dragged, a faint dashed straight line from the
  // point before stands in for its leg; amber past the 100 km a leg can be
  // (2026-11-26, the user).
  add({ id: `${src}-drag`, type: "line", source: `${src}-drag`, layout: { "line-cap": "butt" },
    paint: { "line-color": ["case", ["get", "over"], "#ffb547", "#c8ff2e"], "line-width": 2.5,
      "line-dasharray": [2, 2], "line-opacity": ["case", ["get", "over"], 0.95, 0.6] } });
};
const p2pOptions = {
  favourites,
  exportRoute: (r) => exporter.open(r),
  exportCut: (r) => listExport.openCut(r),
  padding: routePadding({ over: ".p2p-history" }),
  room: mapRoom({ over: ".p2p-history" }),
  knownPlace: (p) => account.knownPlace(p), placeOf: (p) => account.placeOf(p), // Edit's choice names places
};
registerMode("p2p", createP2PMode(map, ready, { ...p2pOptions, addP2PLayers: p2pLayers("p2p") }));

// ----- Edit mode -----
// A second copy of A to B (2026-11-26, the user: Edit mirrors it), with its
// own route, Undo and map layers, for a route it's given: the one on
// screen in the mode it came from (a found loop, a favourite, GPS art), or
// a GPX file.
// The route on screen in mode from, for Edit: a found loop, a favourite, a
// shared link's route (in its view, named as its top bar names it), a
// shared list's (by its own name, or the list's and its number: "London
// Shapes #02"; until 2026-12-13 "Loop #02", and taken as a loop even when
// it was GPS art), GPS art. Any of them that's saved is edited in place,
// wherever it's opened from (2026-12-13, the user; until then only a
// favourite was).
function routeOnScreen(from) {
  if (from === "loop" || from === "favourites" || from === "shared") {
    const route = app.currentRoute();
    if (!route) return null;
    if (app.state.shared) return { route, kind: "shared", name: app.state.shared };
    if (app.state.sharedList) return { route, kind: "shared", name: route.name || `${app.state.sharedList.name} #${app.currentNumber()}` };
    return { route, kind: from === "favourites" ? "favourite" : "loop", number: app.currentNumber(),
      ...(from === "favourites" && { list: saved.viewListName() }) };
  }
  if (from === "art") {
    const route = artMode.currentRoute();
    return route && { route, kind: "art" };
  }
  return null;
}
const editMode = createP2PMode(map, ready, { ...p2pOptions, mode: "edit", source: "edit", addP2PLayers: p2pLayers("edit"), routeOnScreen });
registerMode("edit", editMode);
// The Edit button on the route on screen in Loop, Favourites and GPS art
// (2026-12-07, the user), straight into Edit with it
createEditButton({ routeOnScreen, edit: editMode, favourites, currentMode, setMode });

// ----- the shelf of modes along the bottom -----
// The favourites heart sits in the middle.
createModeBar("loop", map);
// Focus, over the map: frames the current mode's route (js/modes.js)
document.getElementById("focus").addEventListener("click", focusMode);
// Turning a phone or tablet round (portrait and landscape) changes the
// room round the panel completely, so whatever the mode has on the map is
// framed again in it, as Focus frames it (2026-11-30: a route on screen was
// left 70% hidden after turning). Once the layout has settled; not on other
// resizes. Not onto a short screen (a phone on its side, under 500px tall):
// above its panel there's only a strip, and framing in it zoomed out to the
// whole county; the map stays as it was there.
let turned = null;
const short = matchMedia("(max-width: 899px) and (max-height: 500px)");
matchMedia("(orientation: portrait)").addEventListener("change", () => {
  clearTimeout(turned);
  turned = setTimeout(() => { if (!short.matches && !document.getElementById("focus").disabled) focusMode(); }, 400);
});

// A shared link (https://r.rnthe.com/<id>) comes here as #s=<id>: its route
// opens in the shared link's view (above; js/share.js); a shared list's
// (r.rnthe.com/l/<id>) as #l=<id>, its routes in the viewer. The view
// shows at once, saying it's opening; if the link can't be opened, the
// toast says why and it's Loop. A mode chosen meanwhile wins.
const sharedLink = share.linkInAddress();
if (sharedLink) {
  document.getElementById("shared-opening-text").textContent = `Opening the shared ${sharedLink.list ? "list" : "route"}…`;
  setMode("shared");
  const wanted = () => currentMode() === "shared";
  const open = sharedLink.list ? share.openSharedList : share.openShared;
  open(sharedLink.id, app, { wanted }).then((shown) => { if (!shown && wanted()) setMode("loop"); });
}

document.getElementById("list-close").addEventListener("click", () => document.body.classList.remove("list-open"));
