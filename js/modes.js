// Modes: the ways of planning a run, switched from the shelf along the
// bottom of the screen (#modebar), like the tab bars in Strava or Garmin
// Connect. Only Loop works so far; the rest say they're coming.
//
// Saved (internally "favourites"), the bookmark in the middle, is a mode too: it will hold saved
// routes of every kind (loops, A to B, GPS art), so it isn't part of any one
// mode. A mode marked signedIn only shows while signed in (body.signed-in).
//
// Each mode lives in its own module (Loop is js/loop.js) and is plugged in
// by js/main.js with registerMode(id, { canEnter, enter, leave, reselect }).
// Switching asks the new mode's canEnter() (it can refuse, e.g. no
// favourites yet), then calls the old mode's leave() and the new one's
// enter(), and sets <body data-mode>,
// so CSS can show each mode's own panel. A mode should keep to its own map
// sources and layers, and clear them in leave(); the shared map, credits,
// location and satellite controls live in js/map.js.
//
// Modes remember where they were: leaving one keeps its state (routes,
// start, which route, planning or viewing) and where the map was, so coming
// back from the shelf finds it exactly as it was (the map's view since
// 2026-11-16). The view only while the mode has something on the map
// (a start, a point, a route): an empty one leaves the map where it is,
// so a place found in one mode isn't lost going to another (2026-11-30).
// Favourites set keepsView: false, as they frame their own
// routes, and restores: "loop", as leaving them puts loop mode's view back
// themselves (gliding to it).
//
// A shared link's view ("shared", js/main.js, 2026-12-13) is a mode with no
// button on the shelf, so nothing there is lit while it shows; any mode on
// the shelf leaves it. There
// are no back buttons between modes; the shelf is the way between them (the
// user, 2026-11-11). Inside a mode, Back (and the phone's back button, see
// below) undoes New search (Loop or GPS art).

import { syncMarkerSize } from "./map.js";
import { showPanel } from "./panel.js";
import { $, toast } from "./ui.js";

// One look for every mode, current and future (the user, 2026-11-13): each
// icon is drawn in currentColor only, so all are grey on the shelf and white
// when current, on the same lime pill with a lime label (css/styles.css,
// .modebar). No mode gets its own colours. Icons are 24px line drawings;
// Loop is the app's mark, inlined so it can take currentColor too. Its dot
// stays pink, the one exception, because it's the logo (the user).
const icon = (paths) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

export const MODES = [
  { id: "loop", label: "Loop", icon: `<svg viewBox="0 0 512 512" width="26" height="26" aria-hidden="true"><defs><mask id="mode-loop-mask"><rect width="512" height="512" fill="#fff"/><circle cx="252" cy="406.8" r="81.8" fill="#000"/></mask></defs><path d="M135.8 292.9Q108.9 258.1 103.4 234.8Q97.9 211.5 119 173.9Q140 136.3 181.3 121.1L284.1 83.3Q325.4 68.2 349.8 84.8Q374.2 101.5 385.9 143.9L400.1 195.8Q411.7 238.2 412.5 282.2L413.3 321.2Q414.1 365.2 371.5 376.1L294.6 395.9Q252 406.8 228.4 394.4Q204.8 382 177.9 347.2Z" fill="none" stroke="currentColor" stroke-width="50" stroke-linejoin="round" mask="url(#mode-loop-mask)"/><circle class="logo-dot" cx="252" cy="406.8" r="62"/></svg>` },
  { id: "p2p", label: "A to B", icon: icon(
    '<circle cx="5.5" cy="18.5" r="2.5"/><path d="M8 17.3c3.2-1.4 2.8-5.6 6.4-7" stroke-dasharray="2 2.6"/>' +
    '<path d="M18 3a3.5 3.5 0 0 1 3.5 3.5c0 2.6-3.5 6.3-3.5 6.3s-3.5-3.7-3.5-6.3A3.5 3.5 0 0 1 18 3z"/><circle cx="18" cy="6.5" r="1" fill="currentColor" stroke="none"/>') },
  { id: "favourites", label: "Saved", signedIn: true, icon: icon(
    '<path d="M19 21l-7-5.5L5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1z" stroke-linejoin="miter" fill="currentColor"/>') },
  { id: "edit", label: "Edit", icon: icon(
    '<path d="M4 20h4L19.3 8.7a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4 16v4z"/><path d="m13.5 6.5 4 4"/>') },
  // The roadmap's GPS art (Phase 7). Never "Strava art": see ROADMAP.md.
  { id: "art", label: "GPS art", icon: icon(
    '<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/>' +
    '<circle cx="7.5" cy="11.5" r="1.1" fill="currentColor"/><circle cx="10" cy="7.3" r="1.1" fill="currentColor"/><circle cx="15" cy="7.5" r="1.1" fill="currentColor"/>') },
];

const handlers = new Map(); // id -> { canEnter, enter, leave, reselect, canGoBack, goBack, canFocus, focus, keepsView, restores }
const views = new Map(); // id -> the map's view when that mode was left
let current = null;
let map = null;

// Plug in a working mode. Modes without one show "coming soon". reselect()
// runs when the current mode's button is tapped again. canGoBack() says
// whether the mode's Back is showing, and goBack() does it. focus() is the
// Focus button over the map (2026-11-23): it frames the mode's route, or
// its start before there's a route (js/map.js, frameOnMap); canFocus()
// says whether there's one of those, and the button is disabled while
// there isn't. It's asked whenever the mode or <body>'s classes change
// (syncFocus, below), so a mode keeps a class on <body> in step with it,
// as each does already (has-start, p2p-has-point, art-results).
// prepare(from) runs before the mode it's coming from leaves, while that
// one's route is still on screen (Edit takes it then: leaving favourites
// puts loop's routes back, and passes through Loop).
export function registerMode(id, {
  canEnter = () => true, enter = () => {}, leave = () => {}, reselect = () => {}, prepare = () => {},
  canGoBack = () => false, goBack = () => {}, canFocus = () => false, focus = () => {}, keepsView = true, restores = null,
} = {}) {
  handlers.set(id, { canEnter, enter, leave, reselect, prepare, canGoBack, goBack, canFocus, focus, keepsView, restores });
}

// keepsView: true, false, or a function saying which for now (whether the
// mode has anything on the map: Loop, A to B, Edit, GPS art).
const keeps = (h) => (typeof h.keepsView === "function" ? h.keepsView() : h.keepsView);

export const currentMode = () => current;
export const focusMode = () => current && handlers.get(current).focus();
function syncFocus() {
  const btn = $("focus");
  if (btn) btn.disabled = !(current && handlers.get(current).canFocus());
}

// stay: the map stays where it is rather than going back to where this
// mode was left (the Edit button: Edit frames the route it's given, so
// jumping to the last one's view first only flashes it).
export function setMode(id, { stay = false } = {}) {
  if (id === current) {
    if (showPanel()) return; // the panel was swiped away: only that comes back
    return handlers.get(id).reselect();
  }
  const mode = MODES.find((m) => m.id === id);
  if (!mode && !handlers.has(id)) return; // a mode with no shelf button (the shared view) is fine
  if (!handlers.has(id)) return toast(`${mode.label} is coming soon`);
  if (!handlers.get(id).canEnter()) return;
  const from = current && handlers.get(current);
  const was = current; // where it came from (before leaving favourites passes through Loop)
  handlers.get(id).prepare(was);
  if (from && map) {
    if (keeps(from)) views.set(current, { center: map.getCenter(), zoom: map.getZoom() });
    else views.delete(current); // left empty: nothing of an older view to go back to
  }
  from?.leave();
  current = id;
  document.body.dataset.mode = id;
  for (const b of document.querySelectorAll("#modebar [data-mode]")) {
    const on = b.dataset.mode === id;
    b.classList.toggle("active", on);
    b.setAttribute("aria-current", on ? "page" : "false");
  }
  // Back where this mode's map was, at once. A mode seen for the first
  // time, or left empty, starts where the map is.
  const view = views.get(id);
  if (view && !stay && keeps(handlers.get(id)) && from?.restores !== id) map.jumpTo(view);
  handlers.get(id).enter(was);
  syncMarkerSize(); // the start and finish sized for this mode's route (js/map.js)
}

// ----- the phone's back button -----
// It does the same as the current mode's Back. While Back is showing, one
// history entry of ours sits on top: the back button pops it, which goes
// back. When Back goes some other way (Generate in either mode, Back itself,
// another mode), the entry is popped quietly, so no back press is ever
// wasted on it. One entry for every mode, so switching between two modes
// that both show Back keeps it.
const ourEntry = () => history.state?.runthe === "back";
const canGoBack = () => !!current && handlers.get(current).canGoBack();
let popping = false; // waiting for a quiet pop of our entry
function syncHistory() {
  if (popping) return;
  const want = canGoBack();
  if (want && !ourEntry()) history.pushState({ runthe: "back" }, "");
  else if (!want && ourEntry()) { popping = true; history.back(); }
}
addEventListener("popstate", () => {
  if (popping) popping = false;
  else if (canGoBack()) handlers.get(current).goBack();
  syncHistory();
});
new MutationObserver(() => { syncHistory(); syncFocus(); }).observe(document.body, { attributes: true, attributeFilter: ["class", "data-mode"] });
// The modes' Back buttons and Esc: through history when our entry is
// there, so it's used up.
export function goBack() {
  if (ourEntry() && !popping) history.back();
  else if (canGoBack()) handlers.get(current).goBack();
}

// Draw the shelf's buttons into #modebar and open the first mode. map: the
// shared map, whose view each mode keeps.
export function createModeBar(first = "loop", sharedMap = null) {
  map = sharedMap;
  const bar = $("modebar");
  if (!bar) return;
  bar.innerHTML = MODES.map((m) => {
    const cls = [m.signedIn && "signed-in-only", !handlers.has(m.id) && "soon"].filter(Boolean).join(" ");
    return `<button data-mode="${m.id}"${cls ? ` class="${cls}"` : ""}>
      <span class="mode-icon">${m.icon}</span><span class="mode-label">${m.label}</span>
    </button>`;
  }).join("");
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]");
    if (b) setMode(b.dataset.mode);
  });
  setMode(first);
}
