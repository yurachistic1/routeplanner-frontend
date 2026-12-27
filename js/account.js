// Accounts and favourites: Firebase Auth (Google) and Firestore.
//
// Route planning needs none of this, so the Firebase code only loads once
// someone opens sign-in or has signed in here before.
//
// Email-link sign-in was dropped on 2026-12-08 (the user): Firebase's free
// plan sends only 5 sign-in emails a day, and it let a friend make a second
// account by mistake. Accounts made with it can use Google with the same
// Gmail address.
//
// Page elements: #account, #account-dialog (the side menu) and its [data-view]
// sections, #fav, #undo, #undo-btn. Favourites are a mode on the shelf
// (see main.js), shown only when signed in; openFavourites switches to it.
// Body class: signed-in. The Garmin Connect card in the menu is garmin.js.

import { encodeLine, decodeLine, lineId } from "./polyline.js";
import { endsMeet } from "./geometry.js";
import { createGarmin } from "./garmin.js";
import { swipeAway } from "./ui.js";
import { pack as packSurface, unpack as unpackSurface } from "./surface.js";
import { hasProfile, shrinkProfile } from "./profile.js";
import { SDK, CONFIG } from "./firebase.js";
import { listShares, deleteAllShares } from "./share.js";
const UNDO_MS = 5000;
const RECENT_SIGN_IN_MS = 4 * 60 * 1000;
const HAS_ACCOUNT = "runthe.hasAccount";

const $ = (id) => document.getElementById(id);

// Favourites are listed newest first, one row each. They used to be grouped
// by area and length, but a new save pulled its whole area, older routes
// too, up to the top, so the order seemed to change every day (the user,
// 2026-11-16).

// Area names for the favourite rows, from OpenStreetMap's public Nominatim service.
// Its policy (https://operations.osmfoundation.org/policies/nominatim/) allows
// light use triggered by a person, so: only look up when favourites are opened,
// one request at a time at most once a second, and keep every answer on the
// device. Start points are sent rounded to about 100m. Headings simply have no
// name if a lookup fails.
// Looked up at street level (zoom 16), then named by the district that
// address is in. District level (zoom 14) snapped to the nearest district
// instead: Hyde Park Corner came back as East Marylebone (2026-11-13). The
// cache key changed then, so names from the old lookup are dropped.
const NOMINATIM = "https://nominatim.openstreetmap.org/reverse";
const PLACES = "runthe.places.v2";
try { localStorage.removeItem("runthe.places"); } catch {} // blocked storage: nothing to tidy
const LOOKUP_GAP_MS = 1100;
const LOOKUP_WAIT_MS = 10000; // no answer by then: without a name (2026-12-21; it waited for as long as the browser did)
let lookingUp = false;

function placeName(address = {}) {
  const quarter = /centre/i.test(address.quarter ?? "") ? null : address.quarter;
  return quarter ?? address.suburb ?? address.neighbourhood ?? address.hamlet
    ?? address.village ?? address.town ?? address.city ?? "";
}

async function lookUpPlace(key) {
  const [lat, lon] = key.split(",");
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), LOOKUP_WAIT_MS);
  try {
    const res = await fetch(`${NOMINATIM}?format=jsonv2&lat=${lat}&lon=${lon}&zoom=16&addressdetails=1&accept-language=en`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`Place lookup failed (${res.status})`);
    return placeName((await res.json()).address);
  } finally {
    clearTimeout(timer);
  }
}

// Many names (a list's rows, a list's export): one lookup after another,
// LOOKUP_GAP_MS apart, whoever asks, and one between them for the same
// place. Resolves to the name ("" for none there), kept on the device;
// throws if the lookup failed.
let turn = Promise.resolve();
const asking = new Map(); // place key -> its lookup, until it's back
function lookUpInTurn(key) {
  if (asking.has(key)) return asking.get(key);
  const [lat, lon] = key.split(",").map(Number);
  const job = turn.then(async () => {
    const known = knownPlace([lat, lon]); // looked up while this one waited
    if (known) return { name: known };
    const name = await lookUpPlace(key);
    if (name) keepPlace(key, name);
    return { name, asked: true };
  });
  turn = job.catch(() => ({ asked: true })).then(({ asked }) => asked && new Promise((r) => setTimeout(r, LOOKUP_GAP_MS)));
  const named = job.then(({ name }) => name).finally(() => asking.delete(key));
  asking.set(key, named);
  return named;
}
function keepPlace(key, name) {
  try {
    const known = JSON.parse(localStorage.getItem(PLACES) ?? "{}");
    known[key] = name;
    localStorage.setItem(PLACES, JSON.stringify(known));
  } catch {} // blocked storage: looked up again next time
}

// A route's place key: its start rounded to about 100m.
// The longest route Saved takes (firestore.rules; 60 km until 2026-11-21, 250 km until 2026-11-30).
export const MAX_SAVED_M = 1050000;

const placeKey = ([lon, lat]) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

async function namePlaces(routes) {
  const known = JSON.parse(localStorage.getItem(PLACES) ?? "{}");
  const show = (key) => {
    for (const el of document.querySelectorAll(`.ri-place[data-key="${key}"]`)) el.textContent = el.title = known[key];
  };
  const keys = [...new Set(routes.map((r) => r.place))];
  keys.filter((k) => known[k]).forEach(show);

  const missing = keys.filter((k) => !known[k]);
  if (lookingUp || !missing.length) return;
  lookingUp = true;
  try {
    for (const key of missing) {
      const name = await lookUpInTurn(key);
      if (name) {
        known[key] = name;
        show(key);
      }
    }
  } catch (err) {
    console.warn(err); // try again next time favourites are opened
  } finally {
    lookingUp = false;
  }
}

// A single place name for a point ([lat, lon]), for the Export dialog: the
// cached one at once, or "" (knownPlace), or looked up (placeOf, "" if that
// fails). Same rules as the favourites' names: one lookup a person asked
// for, rounded to about 100m, kept on the device.
function knownPlace([lat, lon]) {
  try {
    return JSON.parse(localStorage.getItem(PLACES) ?? "{}")[placeKey([lon, lat])] ?? "";
  } catch {
    return "";
  }
}
async function placeOf(point) {
  const cached = knownPlace(point);
  if (cached) return cached;
  const key = placeKey([point[1], point[0]]);
  try {
    const name = await lookUpPlace(key);
    if (name) keepPlace(key, name);
    return name;
  } catch (err) {
    console.warn(err);
    return "";
  }
}

// ----- routes as they're kept -----
// A favourite keeps what the ground is like along it (js/surface.js) as
// "surface", since 2026-11-30, its spans flat as Firestore can't store
// lists of lists. Before, from 2026-11-08, it kept "info": the uncertain
// paths' stretches, which nothing reads now (a favourite without a surface
// has it looked up when shown, and loses info when it's next changed).
// Shared links (js/share.js) keep a route the same way.
// The climb and height profile (js/profile.js), kept since 2026-11-18,
// cut down to the ~200 heights a favourite keeps (firestore.rules allows
// 400; A to B's chart has up to 600). Favourites saved before, and GPS art
// until 2026-12-03, have none, and get them when shown (js/routeinfo.js).
const heightsOf = (r) => hasProfile(r)
  ? { climb: Math.max(0, Math.round(r.climb ?? 0)), ...shrinkProfile([...r.elevation], r.elevationStep) }
  : {};

// Waypoints (2026-11-26), from A to B and Edit: wp, where each is along
// the line (indices of its points, the encoding keeping every point), and
// legs, each leg's routing (js/p2p.js legCode); both or neither.
const waypointsOf = (r) => Array.isArray(r.wp) && Array.isArray(r.legs) && r.legs.length === r.wp.length - 1 && r.wp.length >= 2
  ? { wp: [...r.wp], legs: [...r.legs] } : {};

// What a favourite holds of route r (firestore.rules says what it may).
const favouriteData = (r) => ({
  line: r.line, distance: r.distance, ...(r.surface && { surface: packSurface(r.surface) }), ...(r.shape && { shape: r.shape.slice(0, 60) }),
  ...(r.kind && { kind: r.kind }), ...heightsOf(r), ...waypointsOf(r),
});

// Route r ({ raw: [[lon, lat], ...], distance, ... }) as it's kept, for a
// shared link, with its own name if it has one (the link is then called by
// it; the share service drops one that reads as a web address).
export const storedRoute = (r) => ({ ...favouriteData({ ...r, line: r.line ?? encodeLine(r.raw) }), ...(r.name && { name: r.name }) });

// A kept route (a favourite, or a shared link's) as the route viewer shows it.
export function viewerRoute(f, id = lineId(f.line)) {
  const raw = decodeLine(f.line), heights = heightsOf(f);
  // The mode that made it (loop, art or p2p), saved since 2026-11-21;
  // before, only GPS art said so (its shape), and the rest stay unknown.
  const kind = f.kind ?? (f.shape ? "art" : undefined);
  // The chart wraps round only where the route ends at its start, and
  // never for A to B (as in its own mode); one that ends elsewhere shows
  // its finish there, as the map does.
  const open = !endsMeet(raw);
  const chartEnd = heights.elevation ? heights.elevationStep * (heights.elevation.length - 1) : f.distance;
  return {
    id, line: f.line, distance: f.distance, raw, start: raw[0], place: placeKey(raw[0]),
    // left out where it wasn't kept, so it's looked up (loop.js renderInfo)
    ...(f.surface && { surface: unpackSurface(f.surface) }),
    ...(kind && { kind }), ...(f.shape && { shape: f.shape }), ...heights, ...waypointsOf(f),
    // a saved route's own name, given in Saved (2026-12-08)
    ...(f.name && { name: f.name }),
    ...((open || kind === "p2p") && { closed: false }),
    ...(open && { marks: [{ m: chartEnd, kind: "finish" }] }),
  };
}

// Remembers an area name the app was told (a shared link's), so it isn't
// looked up again. point: [lat, lon].
function rememberPlace([lat, lon], name) {
  try {
    const known = JSON.parse(localStorage.getItem(PLACES) ?? "{}");
    known[placeKey([lon, lat])] ??= name;
    localStorage.setItem(PLACES, JSON.stringify(known));
  } catch {} // blocked storage: it's looked up when shown
}

// A kept time (a Firestore Timestamp, or { seconds } kept here until it's
// written) in milliseconds, so routes saved within a second (a duplicate,
// 1 ms after its original) still sort.
const millis = (t) => (t ? t.seconds * 1000 + (t.nanoseconds ?? 0) / 1e6 : 0);
// A new id of our own: a list's, or a route's that isn't its line's (a duplicate).
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");

// My routes (2026-12-09, the user): the list a saved route is in until it
// goes into one of yours, in place of All saved, which held every route
// and made routes look as if they could be in several lists. Its routes
// are those with no list of their own; it's a list like the others
// (Rename, Share link, Delete list), first in Saved. Its id, which is also
// its document's under lists/ once it's renamed or shared (none until then:
// its name is MINE_NAME).
export const MINE = "mine";
const MINE_NAME = "My routes";

export function createAccount({ openFavourites = () => {} } = {}) {
  const dialog = $("account-dialog");
  const heart = $("fav");
  const saved = new Map(); // favourite id -> { line, distance, surface?, savedAt, list? }
  // Lists of saved routes (2026-12-08, ROADMAP section 13): list id ->
  // { name, createdAt }, My routes' own (MINE) too once it has one. A
  // route's list is its own "list" (one at most); a route with none is in
  // My routes.
  const lists = new Map();
  // Which list's routes the route viewer holds while Saved is open: a
  // list's id, MINE included (js/saved.js picks it).
  let viewList = MINE;
  // whether the lists were read when the routes were (a failed read leaves
  // every route in My routes, and mustn't look like no lists at all)
  let listsRead = false;
  let app = null;
  let fb = null;
  let user = null;
  let route = null; // the route on screen
  let afterSignIn = null; // what to do once signed in, e.g. save a route
  const undoBar = $("undo");
  let undoAction = null;
  let undoTimer;

  const toast = (msg) => app?.toast(msg);
  const garmin = createGarmin({ idToken: () => user.getIdToken() });
  const favouritesPath = () => `users/${user.uid}/favourites`;
  const listsPath = () => `users/${user.uid}/lists`;

  function load() {
    fb ??= (async () => {
      const [{ initializeApp }, auth, store] = await Promise.all([
        import(`${SDK}/firebase-app.js`),
        import(`${SDK}/firebase-auth.js`),
        import(`${SDK}/firebase-firestore-lite.js`),
      ]);
      const firebase = initializeApp(CONFIG);
      const a = auth.getAuth(firebase);
      auth.onAuthStateChanged(a, onUser);
      return { auth, store, a, db: store.getFirestore(firebase) };
    })().catch((err) => {
      fb = null; // let the next tap try again
      throw err;
    });
    return fb;
  }

  // ----- signed-in state -----
  async function onUser(next) {
    user = next;
    saved.clear();
    lists.clear();
    listsRead = false;
    viewList = MINE;
    document.body.classList.toggle("signed-in", !!user);
    if (user) localStorage.setItem(HAS_ACCOUNT, "1");
    else localStorage.removeItem(HAS_ACCOUNT);
    $("account-email").textContent = user?.email ?? "";
    if (user && dialog.open) setView("account");
    // Back from Garmin's page: open the menu to show how connecting went.
    garmin.userChanged(!!user).then((back) => { if (back && user) open("account"); });
    if (!user) {
      hideUndo();
      app?.exitFavourites(); // don't leave saved routes on screen
      localStorage.removeItem(PLACES);
      return syncHeart();
    }

    try {
      await loadFavourites();
    } catch (err) {
      console.error(err);
      toast("Couldn't load your saved routes.");
    }
    syncHeart();
    const next_ = afterSignIn;
    afterSignIn = null;
    if (next_) {
      dialog.close();
      next_();
    }
  }

  async function loadFavourites() {
    const { store, db } = await load();
    let listsOk = true;
    const [snap, listSnap] = await Promise.all([
      store.getDocs(store.collection(db, favouritesPath())),
      // the lists can't hold up the routes: without them, every route is in My routes
      store.getDocs(store.collection(db, listsPath())).catch((err) => {
        console.error(err);
        listsOk = false;
        return { docs: [] };
      }),
    ]);
    saved.clear();
    for (const d of snap.docs) saved.set(d.id, d.data());
    lists.clear();
    for (const d of listSnap.docs) lists.set(d.id, d.data());
    listsRead = listsOk;
  }

  // ----- dialog -----
  function setView(view) {
    dialog.dataset.view = view;
    $("account-error").textContent = "";
  }
  function open(view) {
    setView(view);
    if (view === "account") {
      garmin.opened();
      countLinks();
    }
    if (!dialog.open) dialog.showModal();
    load().catch(() => showError("Couldn't load sign-in. Check your connection."));
  }
  const showError = (msg) => { $("account-error").textContent = msg; };

  // The Shared links row's count (js/links.js is the page), asked each time
  // the menu opens, as links may have been made or deleted elsewhere.
  async function countLinks() {
    const badge = $("links-count");
    if (!user || !badge) return;
    try {
      const n = (await listShares(await user.getIdToken())).length;
      badge.textContent = n;
      badge.setAttribute("aria-label", n === 1 ? "1 link" : `${n} links`);
      badge.hidden = n === 0;
    } catch (err) {
      console.warn(err); // the row works without its count
    }
  }

  function explain(err) {
    console.error(err);
    switch (err.code) {
      case "auth/popup-closed-by-user":
      case "auth/cancelled-popup-request":
        return "";
      case "auth/popup-blocked":
        return "Your browser blocked the Google window. Allow pop-ups and try again.";
      default:
        return "Something went wrong. Please try again.";
    }
  }

  async function signInGoogle() {
    try {
      const { auth, a } = await load();
      await auth.signInWithPopup(a, new auth.GoogleAuthProvider());
    } catch (err) {
      showError(explain(err));
    }
  }

  // Google allows deleting only soon after signing in, so check first: that way
  // nothing is removed if the account can't be deleted.
  async function confirmIdentity() {
    const { auth } = await load();
    const signedInAgo = Date.now() - Date.parse(user.metadata.lastSignInTime);
    if (signedInAgo < RECENT_SIGN_IN_MS) return true;
    if (user.providerData.some((p) => p.providerId === "google.com")) {
      await auth.reauthenticateWithPopup(user, new auth.GoogleAuthProvider());
      return true;
    }
    showError("For your security, sign out and back in, then delete your account.");
    return false;
  }

  async function deleteAccount() {
    const button = $("delete-confirm");
    button.disabled = true;
    try {
      if (!(await confirmIdentity())) return;
      try {
        await garmin.beforeDelete();
      } catch (err) {
        console.error(err);
        return showError("Couldn't disconnect Garmin, so nothing was deleted. Try again.");
      }
      try {
        await deleteAllShares(await user.getIdToken());
      } catch (err) {
        console.error(err);
        return showError("Couldn't delete your shared links, so nothing was deleted. Try again.");
      }
      const { auth, store, db } = await load();
      const [snap, listSnap] = await Promise.all([
        store.getDocs(store.collection(db, favouritesPath())),
        // lists that can't be read (rules without them) can't have been made
        store.getDocs(store.collection(db, listsPath())).catch(() => ({ docs: [] })),
      ]);
      await Promise.all([...snap.docs, ...listSnap.docs].map((d) => store.deleteDoc(d.ref)));
      await auth.deleteUser(user);
      dialog.close();
      toast("Your account, saved routes and shared links have been deleted.");
    } catch (err) {
      showError(explain(err));
    } finally {
      button.disabled = false;
    }
  }

  // ----- favourites -----
  // Called whenever the favourites change, for hearts drawn elsewhere (GPS
  // art's).
  const watchers = [];

  function idOf(r) {
    r.line ??= encodeLine(r.raw);
    r.id ??= lineId(r.line);
    return r.id;
  }
  // The saved route that route r is, if it's saved: by its id, or else by
  // its line, as one changed since it was saved has an id of its own
  // (moveFavourite) while the same route reached another way (a shared
  // list's) has its line's (2026-12-08, the user: their own list's link
  // showed four of its six routes as not saved, and Save list copied
  // them). Null if it isn't saved.
  function savedIdOf(r) {
    const id = idOf(r);
    if (saved.has(id)) return id;
    const line = lineIdOf(r);
    for (const [k, f] of saved) if (lineIdOf(f) === line) return k;
    return null;
  }
  // The saved route r is, or the id it would be saved under.
  const keyOf = (r) => savedIdOf(r) ?? idOf(r);
  // A line's id, worked out once per route or saved route (and again if its line changes).
  const lineIds = new WeakMap();
  function lineIdOf(x) {
    const known = lineIds.get(x);
    if (known?.line === x.line) return known.id;
    const id = lineId(x.line);
    lineIds.set(x, { line: x.line, id });
    return id;
  }

  // The heart under the map, and the hearts in the route list.
  function syncHeart() {
    for (const tell of watchers) tell();
    const on = !!route && !!savedIdOf(route);
    heart.classList.toggle("on", on);
    heart.setAttribute("aria-pressed", on);
    for (const b of document.querySelectorAll(".ri-heart")) {
      const liked = saved.size > 0 && !!savedIdOf(app.state.routes[+b.dataset.i]);
      b.classList.toggle("on", liked);
      b.setAttribute("aria-pressed", liked);
    }
  }

  // A saved route's list of yours: its id, if that list is still there
  // (null: in My routes, as is one whose list was deleted elsewhere, or
  // never written).
  const listOfEntry = (f) => (f?.list && f.list !== MINE && lists.has(f.list) ? f.list : null);
  // Whether saved route f (as kept) is in list id, My routes or yours.
  const inList = (f, id) => (id === MINE ? !listOfEntry(f) : listOfEntry(f) === id);
  // Whether there's a list id: one of yours; My routes while it has routes
  // or its own document (renamed or shared: an empty list keeps its name
  // and link, as yours do). Deleted, it has neither until a route is saved
  // into it again.
  const hasList = (id) => (id === MINE ? lists.has(MINE) || [...saved.values()].some((f) => !listOfEntry(f)) : lists.has(id));
  const listName = (id) => (id === MINE ? lists.get(MINE)?.name ?? MINE_NAME : lists.get(id)?.name ?? null);
  // The lists in Saved's order: My routes, then yours, oldest first.
  const listOrder = () => [MINE, ...[...lists.entries()]
    .filter(([id]) => id !== MINE)
    .sort(([, a], [, b]) => millis(a.createdAt) - millis(b.createdAt))
    .map(([id]) => id)];

  // One list's saved routes as the viewer shows them, newest first.
  function favouriteRoutes(list = viewList) {
    const newestFirst = [...saved.entries()].sort(([, a], [, b]) => millis(b.savedAt) - millis(a.savedAt));
    return newestFirst
      .filter(([, f]) => inList(f, list))
      .map(([id, f]) => viewerRoute(f, id));
  }
  // The first list with routes, for the viewer when its own has none.
  const firstFull = () => listOrder().find((id) => favouriteRoutes(id).length) ?? MINE;

  // Keeps the favourites list right after a change, staying on the route on
  // screen if it's still there. moved: [from, to], a favourite's ids before
  // and after a move. A list left empty (its last route moved out or
  // removed) or deleted hands the viewer to the first list with routes.
  function refreshFavourites(moved) {
    if (!app.state.favourites) return;
    if (!saved.size) return app.exitFavourites();
    let routes = favouriteRoutes();
    if (!routes.length) {
      viewList = firstFull();
      routes = favouriteRoutes();
    }
    const shown = route && keyOf(route), want = shown && moved?.[0] === shown ? moved[1] : shown;
    const i = want ? routes.findIndex((r) => r.id === want) : -1;
    app.updateRoutes(routes, Math.max(i, 0), i < 0);
    namePlaces(routes);
  }
  // After any change: the viewer's list, then the bookmarks and whatever
  // watches (GPS art's and A to B's bookmarks, Saved's lists and sheet).
  const changed = (moved) => {
    refreshFavourites(moved);
    syncHeart();
  };

  // Writes to one document go in the order they were asked for: moving a
  // route into a list waits for its save, its removal for both.
  const writing = new Map(); // document id -> its last write
  function inOrder(id, job) {
    const p = (writing.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      await moving.get(id); // one just moved here (Edit) is written first
      return job(await load());
    });
    writing.set(id, p);
    p.finally(() => { if (writing.get(id) === p) writing.delete(id); }).catch(() => {});
    return p;
  }
  // A time for Firestore: as kept, or now where it was only kept here (a
  // route saved a moment ago: the device's clock may run ahead of the
  // server's, which refuses a time to come).
  const keptTime = (store, t) => (t instanceof store.Timestamp ? t : store.serverTimestamp());
  // After a write that took the server's time: that time, read back and kept
  // here in place of the device's, so a copy or an Undo keeps its place
  // after a reload too. key: savedAt (routes) or createdAt (lists).
  async function serverTime(store, ref, map, id, key) {
    const t = (await store.getDoc(ref).catch(() => null))?.data()?.[key];
    const now = map.get(id);
    if (!(t instanceof store.Timestamp) || !now || now[key] instanceof store.Timestamp) return;
    map.set(id, { ...now, [key]: t });
    changed();
  }

  // Saves route r if it isn't already: in no list of yours, so in My routes.
  // then(): once it's saved here (js/saved.js opens its sheet). Signed out,
  // sign-in comes first, and then it's saved.
  function saveRoute(r, then) {
    if (!user) {
      afterSignIn = () => saveRoute(r, then);
      return open("signin");
    }
    const id = keyOf(r);
    if (saved.has(id)) return then?.();
    // the name it was given in Export before saving, if it was (taken away
    // there: none), or a shared one's, the name it was shared with
    const line = lineIdOf(r), named = unsaved.has(line), given = named ? unsaved.get(line) : r.name;
    unsaved.delete(line);
    const fav = { ...favouriteData(r), ...(given && { name: given.slice(0, 60) }) };
    saved.set(id, { ...fav, savedAt: { seconds: Date.now() / 1000 } });
    changed();
    then?.();
    inOrder(id, async ({ store, db }) => {
      const ref = store.doc(db, favouritesPath(), id);
      await store.setDoc(ref, { ...fav, savedAt: store.serverTimestamp() });
      await serverTime(store, ref, saved, id, "savedAt");
    })
      .catch((err) => {
        console.error(err);
        saved.delete(id);
        if (named) unsaved.set(line, given); // its name from Export stays with it
        changed();
        toast("Couldn't save the route. Try again?");
      });
  }

  // Removes route r from saved, offering Undo (which puts it back as it
  // was, its list too), except where the mode it's in can't take it back
  // (A to B's route on screen stops following it: undo false).
  function removeRoute(r, { undo = true } = {}) {
    const id = keyOf(r), before = saved.get(id);
    if (!user || !before) return;
    const wasInFavourites = app.state.favourites;
    saved.delete(id);
    changed();
    const wasLast = !saved.size;
    const write = inOrder(id, ({ store, db }) => store.deleteDoc(store.doc(db, favouritesPath(), id)));
    if (undo) {
      offerUndo("Removed from saved", async () => {
        await write.catch(() => {});
        restoreRoute(id, before);
        if (wasLast && wasInFavourites) openFavourites(); // removing the last one left Saved
      });
    }
    write.catch((err) => {
      console.error(err);
      hideUndo();
      saved.set(id, before);
      changed();
      toast("Couldn't update your saved routes. Try again?");
    });
  }
  // Undo: a removed route back as it was kept, at its old place in the list.
  function restoreRoute(id, entry) {
    if (!user || saved.has(id)) return;
    const { list, ...rest } = entry;
    const back = lists.has(list) ? entry : rest; // its list deleted meanwhile: My routes
    saved.set(id, back);
    changed();
    inOrder(id, async ({ store, db }) => {
      const ref = store.doc(db, favouritesPath(), id);
      await store.setDoc(ref, { ...back, savedAt: keptTime(store, back.savedAt) });
      await serverTime(store, ref, saved, id, "savedAt");
    })
      .catch((err) => {
        console.error(err);
        saved.delete(id);
        changed();
        toast("Couldn't put the route back. Try again?");
      });
  }

  // Moves route r into a list (its id), or into My routes (MINE or null:
  // out of any of yours).
  function setList(r, to) {
    const list = to === MINE ? null : to;
    const id = keyOf(r), before = saved.get(id);
    if (!user || !before || listOfEntry(before) === list) return Promise.resolve();
    const put = (entry, l) => {
      const { list: _, ...rest } = entry;
      return l ? { ...rest, list: l } : rest;
    };
    saved.set(id, put(before, list));
    changed();
    return inOrder(id, async ({ store, db }) => {
      // a list made a moment ago is stored first: if it can't be, the
      // route stays out of it (and only the list's failure is said)
      if (list) await writing.get(list);
      await store.updateDoc(store.doc(db, favouritesPath(), id), { list: list ?? store.deleteField() });
    })
      .catch((err) => {
        console.error(err);
        const now = saved.get(id);
        if (now) saved.set(id, put(now, listOfEntry(before)));
        changed();
        if (!list || lists.has(list)) toast("Couldn't move the route. Try again?");
      });
  }

  // Names route r: the user's own name for it (2026-12-08), shown in
  // Saved, the top bar, Export and Edit; an empty name takes it away. A
  // route not saved can be named too, from Export (2026-12-09, the user),
  // for its Garmin course, GPX and link: kept here by its line until the
  // page closes (unsaved, below), and saved with it if it's saved.
  function renameRoute(r, name) {
    const id = keyOf(r), before = saved.get(id), next = name || null;
    if (!before) return void unsaved.set(lineIdOf(r), next);
    if (!user || (before.name ?? null) === next) return;
    const put = (entry, n) => {
      const { name: _, ...rest } = entry;
      return n ? { ...rest, name: n } : rest;
    };
    saved.set(id, put(before, next));
    changed();
    inOrder(id, ({ store, db }) => store.updateDoc(store.doc(db, favouritesPath(), id), { name: next ?? store.deleteField() }))
      .catch((err) => {
        console.error(err);
        const now = saved.get(id);
        if (now) saved.set(id, put(now, before.name ?? null));
        changed();
        toast("Couldn't rename the route. Try again?");
      });
  }
  // Route r's own name: a saved route's (r may be another mode's copy of
  // it), or null if it has none; for one not saved, the name given it in
  // Export, null if it was taken away there, undefined if it was never
  // named here (so a shared route keeps the name it came with).
  const unsaved = new Map(); // line id → name or null, for routes not saved
  function nameOf(r) {
    const entry = saved.get(keyOf(r));
    return entry ? entry.name ?? null : unsaved.get(lineIdOf(r));
  }

  // A new list, empty; returns its id at once (routes can go into it
  // straight away: their writes wait for the list's, in setList). id: a
  // new one, or MINE for My routes' own document (renamed or shared);
  // failed: what the toast says if it can't be stored (null: nothing).
  function createList(name, { id = newId(), failed = "Couldn't make the list. Try again?" } = {}) {
    lists.set(id, { name, createdAt: { seconds: Date.now() / 1000 } });
    changed();
    inOrder(id, async ({ store, db }) => {
      const ref = store.doc(db, listsPath(), id);
      await store.setDoc(ref, { name, createdAt: store.serverTimestamp() });
      await serverTime(store, ref, lists, id, "createdAt");
    })
      .catch((err) => {
        console.error(err);
        lists.delete(id); // routes moved into it are in My routes again (listOfEntry)
        changed();
        if (failed) toast(failed);
      });
    return id;
  }
  // Before a list's link is made (js/listshare.js): My routes gets its own
  // document, so it keeps its link while it's empty, as yours do.
  function keepList(id) {
    if (id === MINE && user && !lists.has(MINE)) createList(MINE_NAME, { id: MINE, failed: null });
  }

  function renameList(id, name) {
    const before = lists.get(id);
    if (!user || listName(id) === name) return;
    if (!before) {
      // My routes, renamed for the first time: its name gets a document
      if (id === MINE) createList(name, { id, failed: "Couldn't rename the list. Try again?" });
      return;
    }
    lists.set(id, { ...before, name });
    changed();
    inOrder(id, ({ store, db }) => store.updateDoc(store.doc(db, listsPath(), id), { name }))
      .catch((err) => {
        console.error(err);
        if (lists.has(id)) lists.set(id, { ...lists.get(id), name: before.name });
        changed();
        toast("Couldn't rename the list. Try again?");
      });
  }

  // Writes, up to 450 to a batch (Firestore takes 500 at most): each of
  // ops is (batch) => a write. Committed one batch after another.
  async function commitAll(store, db, ops) {
    for (let i = 0; i < ops.length; i += 450) {
      const batch = store.writeBatch(db);
      for (const op of ops.slice(i, i + 450)) op(batch);
      await batch.commit();
    }
  }
  // A list's write that writes its routes too: the routes' own writes
  // after it wait for it (inOrder), as for their own.
  function holdWrites(rids, p) {
    for (const rid of rids) {
      const q = Promise.all([writing.get(rid)?.catch(() => {}), p.catch(() => {})]);
      writing.set(rid, q);
      q.finally(() => { if (writing.get(rid) === q) writing.delete(rid); });
    }
  }

  // Deletes a list and the routes in it (2026-12-09, the user: a route is
  // in one list, so they go with it; js/saved.js asks first). My routes
  // too: its routes, and its own name and link if it has them; it's back,
  // as My routes, with the next route saved into it. Undo brings back the
  // list and its routes. Not My routes if the lists couldn't be read (then
  // every route looks as if it's in it). False if nothing was deleted.
  function deleteList(id) {
    if (!user || !hasList(id) || (id === MINE && !listsRead)) return false;
    const name = listName(id), entry = lists.get(id) ?? null; // My routes may have no document
    const members = [...saved].filter(([, f]) => inList(f, id));
    const wasInFavourites = app.state.favourites;
    if (entry) lists.delete(id);
    for (const [rid] of members) saved.delete(rid);
    const wasLast = !saved.size;
    changed();
    // the routes' writes asked for before this one (taken now: after it,
    // holdWrites makes theirs wait for it)
    const pending = members.map(([rid]) => writing.get(rid)?.catch(() => {}));
    const write = inOrder(id, async ({ store, db }) => {
      await Promise.all(pending);
      await commitAll(store, db, [
        ...(entry ? [(b) => b.delete(store.doc(db, listsPath(), id))] : []),
        ...members.map(([rid]) => (b) => b.delete(store.doc(db, favouritesPath(), rid))),
      ]);
    });
    holdWrites(members.map(([rid]) => rid), write);
    offerUndo(`Deleted ${name}`, async () => {
      await write.catch(() => {});
      restoreList(id, entry, members);
      if (wasLast && wasInFavourites) openFavourites(); // deleting the last routes left Saved
    });
    write.catch((err) => {
      console.error(err);
      hideUndo();
      putListBack(id, entry, members);
      toast("Couldn't delete the list. Try again?");
    });
    return true;
  }
  // members: [route id, route as kept] for each route that was in it.
  function putListBack(id, entry, members) {
    if (entry) lists.set(id, entry);
    for (const [rid, f] of members) if (!saved.has(rid)) saved.set(rid, f);
    changed();
  }
  function restoreList(id, entry, members) {
    if (!user || (entry && lists.has(id))) return;
    const back = members.filter(([rid]) => !saved.has(rid));
    putListBack(id, entry, back);
    const write = inOrder(id, async ({ store, db }) => {
      await commitAll(store, db, [
        ...(entry ? [(b) => b.set(store.doc(db, listsPath(), id), { name: entry.name, createdAt: keptTime(store, entry.createdAt) })] : []),
        ...back.map(([rid, f]) => (b) => b.set(store.doc(db, favouritesPath(), rid), { ...f, savedAt: keptTime(store, f.savedAt) })),
      ]);
      if (entry) await serverTime(store, store.doc(db, listsPath(), id), lists, id, "createdAt");
    });
    holdWrites(back.map(([rid]) => rid), write);
    write.catch((err) => {
      console.error(err);
      if (entry) lists.delete(id);
      for (const [rid] of back) saved.delete(rid);
      changed();
      toast("Couldn't bring the list back. Try again?");
    });
  }

  // A copy of saved route r, with an id of its own, just after it in the
  // list (1 ms newer, or more past copies already there) and in the same
  // list, so one can be changed in Edit and the other kept. A named route's
  // copy is "Copy of Morning loop" (a copy of that, the same; the user,
  // 2026-12-08); an unnamed one's stays unnamed, its number telling them
  // apart. Resolves to the copy's id, or null.
  async function duplicate(r) {
    const from = keyOf(r), original = saved.get(from);
    if (!user || !original) return null;
    const before = original.name && !original.name.startsWith("Copy of ")
      ? { ...original, name: `Copy of ${original.name}`.slice(0, 60) } : original;
    const id = newId();
    // 1 ms after the original, or the first free millisecond after that
    const after = (orig) => {
      const taken = new Set([...saved].filter(([k]) => k !== id).map(([, f]) => millis(f.savedAt)));
      let t = millis(orig) + 1;
      while (taken.has(t)) t += 1;
      return t;
    };
    saved.set(id, { ...before, savedAt: { seconds: after(before.savedAt) / 1000 } });
    changed();
    try {
      await inOrder(id, async ({ store, db }) => {
        // the original's save first: then its time is the server's (serverTime)
        await writing.get(from)?.catch(() => {});
        const orig = saved.get(from)?.savedAt ?? before.savedAt;
        const time = orig instanceof store.Timestamp ? store.Timestamp.fromMillis(after(orig)) : store.serverTimestamp();
        const ref = store.doc(db, favouritesPath(), id);
        await store.setDoc(ref, { ...before, savedAt: time });
        if (time instanceof store.Timestamp) {
          if (saved.has(id)) saved.set(id, { ...saved.get(id), savedAt: time });
          changed();
        } else await serverTime(store, ref, saved, id, "savedAt");
      });
      return id;
    } catch (err) {
      console.error(err);
      saved.delete(id);
      changed();
      toast("Couldn't duplicate the route. Try again?");
      return null;
    }
  }

  // A shared list saved as your own (Save list, js/saved.js): a new list of
  // its name with its routes (viewer routes, newest first), each saved as
  // one saved from the viewer is (its id its line's), keeping its name. One
  // you'd saved already stays as it was, except that one in My routes goes
  // into the new one. then({ id, stayed }) once it's here (stayed: how many
  // stayed in lists of yours); if every route is in one already, there's
  // no new list (id null). Signed out, sign-in comes first.
  // copies: every route goes in as a new one with an id of its own, even
  // one saved already or in routes twice (a cut route's pieces, as laps are;
  // the user, 2026-12-23): changing one never changes another.
  function saveList(name, routes, then, { copies = false } = {}) {
    if (!user) {
      afterSignIn = () => saveList(name, routes, then, { copies });
      return open("signin");
    }
    const id = newId(), now = Date.now();
    const added = [], moved = [];
    let stayed = 0;
    for (const r of routes) {
      if (copies) {
        added.push({ rid: newId(), fav: { ...favouriteData({ ...r, line: r.line ?? encodeLine(r.raw) }), ...(r.name && { name: r.name.slice(0, 60) }), list: id } });
        continue;
      }
      const rid = keyOf(r), have = saved.get(rid);
      if (have) {
        if (listOfEntry(have)) stayed += 1;
        else if (!moved.includes(rid)) moved.push(rid);
      } else if (!added.some((a) => a.rid === rid)) { // not the same route twice
        added.push({ rid, fav: { ...favouriteData(r), ...(r.name && { name: r.name.slice(0, 60) }), list: id } });
      }
    }
    if (!added.length && !moved.length) return then?.({ id: null, stayed });
    lists.set(id, { name, createdAt: { seconds: now / 1000 } });
    for (const rid of moved) saved.set(rid, { ...saved.get(rid), list: id });
    // newest first as they came: each a millisecond older than the one before
    added.forEach(({ rid, fav }, i) => saved.set(rid, { ...fav, savedAt: { seconds: (now - 1 - i) / 1000 } }));
    changed();
    then?.({ id, stayed });
    inOrder(id, async ({ store, db }) => {
      const ref = store.doc(db, listsPath(), id);
      await store.setDoc(ref, { name, createdAt: store.serverTimestamp() });
      // the server's time, so no route's is ahead of it (the rules refuse a time to come)
      const t = (await store.getDoc(ref).catch(() => null))?.data()?.createdAt;
      if (t instanceof store.Timestamp && lists.has(id)) lists.set(id, { ...lists.get(id), createdAt: t });
      const base = t instanceof store.Timestamp ? t.toMillis() : Date.now() - 120000;
      await Promise.all(moved.map((rid) => writing.get(rid)?.catch(() => {})));
      const batch = store.writeBatch(db);
      added.forEach(({ rid, fav }, i) => {
        const savedAt = store.Timestamp.fromMillis(base - 1 - i);
        batch.set(store.doc(db, favouritesPath(), rid), { ...fav, savedAt });
        if (saved.has(rid)) saved.set(rid, { ...saved.get(rid), savedAt });
      });
      for (const rid of moved) batch.update(store.doc(db, favouritesPath(), rid), { list: id });
      await batch.commit();
      changed();
    }).catch((err) => {
      console.error(err);
      // the list may be written without its routes: it goes, and they with it
      load().then(({ store, db }) => store.deleteDoc(store.doc(db, listsPath(), id))).catch(() => {});
      lists.delete(id);
      for (const { rid } of added) saved.delete(rid);
      for (const rid of moved) {
        const { list: _, ...rest } = saved.get(rid) ?? {};
        if (saved.has(rid)) saved.set(rid, rest);
      }
      changed();
      toast("Couldn't save the list. Try again?");
    });
  }

  // A list as its shared link keeps it (js/listshare.js): its name, and its
  // routes, newest first, as they're kept (with their own names), each with
  // the start's area name where it's known. Null if there's no such list.
  function keptList(id) {
    if (!hasList(id)) return null;
    const routes = [...saved.values()]
      .filter((f) => inList(f, id))
      .sort((a, b) => millis(b.savedAt) - millis(a.savedAt))
      .map(({ savedAt: _, list: __, ...f }) => {
        const [lon, lat] = decodeLine(f.line)[0] ?? [];
        const place = lat == null ? null : knownPlace([lat, lon]);
        return { ...f, ...(place && { place }) };
      });
    return { name: listName(id), routes };
  }

  // The lists, My routes first (whether it's there or not: hasList), then
  // yours, oldest first, each with its routes (newest first), for Saved and
  // the save sheet.
  function listsInfo() {
    return listOrder().map((id) => ({ id, name: listName(id), routes: favouriteRoutes(id) }));
  }

  // "info" too: kept before surfaces were, and dropped when changed
  const OPTIONAL = ["info", "surface", "shape", "kind", "climb", "elevation", "elevationStep", "wp", "legs"];

  // An A to B favourite follows its route as it changes (js/p2p.js): the
  // same favourite (r.id) overwritten, keeping when it was first saved, so
  // its place and number in the list stay. Only while it's still saved:
  // one removed meanwhile isn't brought back.
  async function updateFavourite(r) {
    const id = r.id, before = saved.get(id);
    if (!user || !before) return;
    r.line = encodeLine(r.raw); // the route's line now
    const fav = favouriteData(r);
    // its list and name stay (updateDoc below leaves those fields as they are)
    saved.set(id, { ...fav, savedAt: before.savedAt, ...(before.list && { list: before.list }), ...(before.name && { name: before.name }) });
    changed();
    try {
      await moving.get(id); // one just moved here is written first
      const { store, db } = await load();
      // savedAt is left as it is; fields the route no longer has go
      const gone = Object.fromEntries(OPTIONAL.filter((k) => !(k in fav)).map((k) => [k, store.deleteField()]));
      await store.updateDoc(store.doc(db, favouritesPath(), id), { ...fav, ...gone });
    } catch (err) {
      console.error(err);
      toast("Couldn't save the changes to your saved route. They'll go with the next one.");
    }
  }

  // What was looked up for a favourite that lacked it (its heights and its
  // surface, js/routeinfo.js), kept in it, so it isn't asked for again
  // (2026-12-03, the user): only those fields are written, only those it
  // doesn't have yet, and only while it's still saved. Nothing else about
  // it changes: not its id, its place in the list, or when it was saved.
  async function keepInfo(r) {
    const id = keyOf(r), before = saved.get(id);
    if (!user || !before) return;
    const add = {
      ...(!before.surface && r.surface && { surface: packSurface(r.surface) }),
      ...(!hasProfile(before) && heightsOf(r)),
    };
    if (!Object.keys(add).length) return;
    saved.set(id, { ...before, ...add });
    try {
      await moving.get(id); // one just moved here is written first
      const { store, db } = await load();
      await store.updateDoc(store.doc(db, favouritesPath(), id), add);
    } catch (err) {
      console.error(err); // kept here until the page is left, and looked up and written again after that
    }
  }

  // Whether favourite id is made from its line (idOf), as one hearted in
  // Loop, GPS art or the viewer is until it's changed.
  const madeFromLine = (id) => saved.has(id) && lineId(saved.get(id).line) === id;

  // Moves favourite from (one whose id is its line's) to r.id, an id of its
  // own, with route r's line now (2026-11-29, the user: so Loop no longer
  // takes it for the loop it was): made again and the old one deleted in
  // one write, keeping when it was first saved, so its place and number in
  // the list stay. Resolves false, with the old one back, if it fails.
  const moving = new Map(); // id -> the move to it, until written
  async function moveFavourite(from, r) {
    const before = saved.get(from), id = r.id;
    if (!user || !before) return false;
    r.line = encodeLine(r.raw);
    // it stays in its list, with its name
    const fav = { ...favouriteData(r), ...(before.list && { list: before.list }), ...(before.name && { name: before.name }) };
    saved.delete(from);
    saved.set(id, { ...fav, savedAt: before.savedAt });
    changed([from, id]); // staying on it
    app.favouriteMoved(from, id); // Favourites come back on it
    const write = (async () => {
      await writing.get(from)?.catch(() => {}); // its save, or a move into a list, first
      const { store, db } = await load();
      const t = before.savedAt;
      const savedAt = t instanceof store.Timestamp ? t : store.Timestamp.fromMillis(t.seconds * 1000);
      const batch = store.writeBatch(db);
      batch.set(store.doc(db, favouritesPath(), id), { ...fav, savedAt });
      batch.delete(store.doc(db, favouritesPath(), from));
      await batch.commit();
    })();
    moving.set(id, write.catch(() => {}));
    try {
      await write;
      return true;
    } catch (err) {
      console.error(err);
      if (!saved.has(id)) { // removed meanwhile: the old one goes too
        load().then(({ store, db }) => store.deleteDoc(store.doc(db, favouritesPath(), from))).catch(() => {});
        return false;
      }
      saved.delete(id);
      saved.set(from, before);
      changed([id, from]);
      app.favouriteMoved(id, from);
      toast("Couldn't save the changes to your saved route. They'll go with the next one.");
      return false;
    } finally {
      moving.delete(id);
    }
  }

  // The Undo bar: what was done ("Removed from saved", "Deleted Long runs")
  // and the way back. A newer offer replaces this one, so clearing out
  // several isn't held up.
  function offerUndo(text, action) {
    undoBar.querySelector("span").textContent = text;
    undoAction = action;
    undoBar.classList.remove("show");
    void undoBar.offsetWidth; // restart the animation, so a new offer is noticeable
    undoBar.classList.add("show");
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, UNDO_MS);
  }

  function hideUndo() {
    clearTimeout(undoTimer);
    undoAction = null;
    undoBar.classList.remove("show");
  }
  // Swiped away (touch screens), the removal stands, as when it times out.
  swipeAway(undoBar, {
    edge: "bottom",
    onStart: () => clearTimeout(undoTimer),
    onBack: () => { undoTimer = setTimeout(hideUndo, 2500); },
    onGone: hideUndo,
  });

  // Whether there's anything to show, saying so if not.
  function hasFavourites() {
    if (!saved.size) toast("Nothing saved yet. Tap the bookmark on a route to save it.");
    return saved.size > 0;
  }
  // Saved opens on the routes of the list it was left on (js/saved.js),
  // or the first with routes if that list has gone or emptied.
  async function showFavourites() {
    dialog.close();
    if (!saved.size) return;
    if (!favouriteRoutes().length) viewList = firstFull();
    const routes = favouriteRoutes();
    await app.showRoutes(routes, { favourites: true, start: routes[0].start });
    namePlaces(routes);
  }
  // Puts one list's routes (its id, MINE included) in the viewer, staying
  // on the route on screen if it's in it. False if the list is empty, and
  // then the viewer keeps what it had.
  function viewListOf(list) {
    if (!favouriteRoutes(list).length) return false;
    viewList = list;
    if (!app.state.favourites) return true;
    const routes = favouriteRoutes();
    const shown = route && keyOf(route);
    const i = shown ? routes.findIndex((r) => r.id === shown) : -1;
    // a list of other routes: its newest is shown, as the map moves to it;
    // its rows come in as a list opening (swap: js/saved.js unfolds them)
    app.updateRoutes(routes, Math.max(i, 0), i < 0, { swap: true });
    namePlaces(routes);
    return true;
  }

  // ----- wiring -----
  $("account").addEventListener("click", () => open(user ? "account" : "signin"));
  $("account-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { afterSignIn = null; });
  // The panel fills the dialog, so a click on the dialog itself is the backdrop.
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  // The bookmark (#fav) is wired by js/saved.js, which opens its sheet.
  $("google-signin").addEventListener("click", signInGoogle);
  $("delete-account").addEventListener("click", () => setView("delete"));
  $("delete-cancel").addEventListener("click", () => setView("account"));
  $("delete-confirm").addEventListener("click", deleteAccount);
  $("undo-btn").addEventListener("click", () => {
    const undo = undoAction;
    hideUndo();
    undo?.();
  });
  $("sign-out").addEventListener("click", async () => {
    const { auth, a } = await load();
    await auth.signOut(a);
    dialog.close();
  });

  // Someone who has signed in here before.
  async function start() {
    localStorage.removeItem("runthe.signInEmail"); // a pending email link's address, from before 2026-12-08
    if (!localStorage.getItem(HAS_ACCOUNT)) return;
    try {
      await load();
    } catch (err) {
      console.error(err);
    }
  }

  return {
    attach(a) { app = a; start(); },
    garmin,
    signedIn: () => !!user,
    // For calls that need to know who's signed in: null when no one is.
    uid: () => user?.uid ?? null,
    idToken: () => (user ? user.getIdToken() : Promise.resolve(null)),
    // how routes are kept, for shared links (js/share.js)
    storedRoute,
    viewerRoute,
    rememberPlace,
    // Opens sign-in, then runs then() once signed in.
    signIn(then) {
      afterSignIn = then;
      open("signin");
    },
    knownPlace,
    placeOf,
    placeInTurn: ([lat, lon]) => lookUpInTurn(placeKey([lon, lat])), // many of them (js/listexport.js)
    routeShown(r) { route = r; syncHeart(); },
    shownRoute: () => route, // the route on screen in Loop's viewer (Loop, Saved, a shared link's)
    saveRoute,
    removeRoute,
    updateFavourite,
    keepInfo,
    madeFromLine,
    moveFavourite,
    // For other modes' bookmarks: r is { raw: [[lon, lat], ...], distance }.
    isFavourite: (r) => !!savedIdOf(r),
    // the saved route r is, by id or line, or null (Edit edits it in place)
    savedIdOf,
    // The saved route that r (just a line: a GPX file's) is, as Saved shows
    // it, with its list's name and its number there; or null.
    savedRouteOf(r) {
      const id = savedIdOf(r);
      if (!id) return null;
      const list = listOfEntry(saved.get(id)) ?? MINE, routes = favouriteRoutes(list);
      const i = routes.findIndex((x) => x.id === id);
      return { route: routes[i], list: listName(list), number: String(routes.length - i).padStart(2, "0") }; // they count up from the oldest
    },
    onFavouritesChange(tell) { watchers.push(tell); },
    hasFavourites,
    showFavourites,
    // lists (js/saved.js)
    listOf: (r) => listOfEntry(saved.get(keyOf(r))),
    // Whether every one of routes is saved in a list of yours, so Save list
    // would add nothing (a shared list's, js/saved.js).
    allInLists: (routes) => routes.length > 0 && routes.every((r) => !!listOfEntry(saved.get(savedIdOf(r)))),
    listName,
    listsInfo,
    routesIn: (list) => favouriteRoutes(list),
    viewList: () => viewList,
    viewListOf,
    setList,
    renameRoute,
    nameOf,
    createList: (name) => createList(name),
    renameList,
    deleteList,
    duplicate,
    namePlaces,
    // shared lists (js/listshare.js, js/saved.js)
    saveList,
    keptList,
    hasList,
    keepList,
    listsRead: () => listsRead,
  };
}
