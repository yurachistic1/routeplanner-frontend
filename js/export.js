// Exporting a route: the Export dialog, with Download GPX, Copy link (a
// short link to share, js/share.js) and, where there's a Garmin service,
// Send to Garmin Connect. Design: ROADMAP Phase 6 G3 (mockups in
// designs/garmin-export.html) and §6 question 14 (designs/share-mockups).
//
// Without a Garmin service (SERVICES in js/garmin.js: other addresses than
// live, staging and local) the dialog has no Garmin card. Until Copy link came
// (2026-11-23) the panels' button downloaded the GPX at once there.
//
// Page elements: #download, #art-download, #p2p-export (the panels' buttons),
// #export-dialog and its #export-* parts.

import { GARMIN_BASE } from "./garmin.js";
import { keptIndices } from "./geometry.js";
import { routeCard, shapeLabel } from "./loop.js";
import { encodeLine, lineId } from "./polyline.js";
import { nameHint } from "./share.js";

const $ = (id) => document.getElementById(id);
const km = (m) => (m / 1000).toFixed(1);
export const COURSES_OFF = "Turn Courses on in Garmin Connect's settings for Runthe, or disconnect and connect again with Courses on.";

// A route's name as Garmin courses and GPX files get it: its own, if it has
// one (a saved route's, 2026-12-08), else "Paddington 10.2 km 48 m 30
// November"; GPS art adds its shape: "Heart, Paddington 29.0 km 30 November".
// It began with "Runthe" until 2026-12-24 (the user: a small watch shows only
// the start of a name, so the place comes first). The climb (where it has
// heights) and the day tell apart routes from the same place of the same
// length in Garmin Connect (2026-11-30, the user: two loops sent were both
// "St Pancras 3.0 km"; the day was dd.mm until later that day). place: the
// start's area name, or "".
export function courseName(route, place) {
  if (route.name) return route.name;
  const shape = route.kind === "art" && route.shape ? shapeLabel(route.shape) : "";
  const where = shape && place ? `${shape}, ${place}` : shape || place;
  const climb = route.heights && route.climb != null ? `${Math.round(route.climb)} m` : "";
  const day = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  return [where, `${km(route.distance)} km`, climb, day].filter(Boolean).join(" ");
}

// name as a file's, without its ending: characters some systems don't allow
// in file names go, and dots and spaces at either end.
export const fileName = (name) =>
  name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "") || "Route";

// The route as a GPX file's text. heights: one per point, in metres (see
// heightsAt in profile.js), or none. name: from courseName.
export function gpxText({ points, heights }, name) {
  const ele = (i) => (heights ? `<ele>${heights[i]}</ele>` : "");
  const pts = points.map(([lat, lon], i) => `<trkpt lat="${lat}" lon="${lon}">${ele(i)}</trkpt>`).join("");
  const xml = name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); // places like "Elephant & Castle"
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="runthe"><trk><name>${xml}</name><trkseg>${pts}</trkseg></trk></gpx>`;
}

// Downloads blob as file. Its address is kept a while, as iPhones ask before
// downloading and fetch it only once they're answered.
export function saveFile(blob, file) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 40000);
}

// Why a send failed, and what to do, in one or two sentences (2026-11-30,
// the user: every failure said "check your connection", even a route the
// service had refused as too long). err: from js/garmin.js, with the
// service's reason and the HTTP status, or neither where it never answered.
function sendFailed(err) {
  switch (err.reason) {
    case "rate_limited": return "Garmin's limit for today is reached. Try again tomorrow, or download the GPX.";
    case "too_long": return "That's longer than Garmin Connect takes in one course (about 1,000 km, in 10,000 points). Download the GPX instead?";
    case "bad_course": return "Runthe couldn't turn this route into a Garmin course. Download the GPX and import it in Garmin Connect instead?";
    case "garmin_refused": return "Garmin Connect turned this route down. Try again, or download the GPX and import it there.";
    case "garmin_down": return "Garmin Connect isn't answering just now. Try again in a few minutes, or download the GPX.";
  }
  if (!err.status) return "Couldn't reach Runthe's Garmin service. Check your connection and try again.";
  if (err.status === 401) return "You've been signed out. Sign in again to send routes to your watch.";
  return "Something went wrong on our side. Try again in a moment, or download the GPX.";
}

// Garmin takes courses of up to GARMIN_MAX_POINTS points: a longer line (a
// GPX file of hundreds of km) is simplified until it fits, its heights
// kept with the points that stay (2026-11-30).
const GARMIN_MAX_POINTS = 10000;
function forGarmin({ points, heights }) {
  if (points.length <= GARMIN_MAX_POINTS) return { points, heights };
  const lonLat = points.map(([lat, lon]) => [lon, lat]);
  let kept = null;
  for (let tol = 2; !kept || kept.length > GARMIN_MAX_POINTS; tol *= 2) kept = keptIndices(lonLat, tol);
  return { points: kept.map((i) => points[i]), heights: heights && kept.map((i) => heights[i]) };
}

// The route as Runthe's Garmin service takes it. name: from courseName;
// line: its line id, so it's remembered as sent.
export function courseOf(route, name, line) {
  const { points, heights } = forGarmin(route);
  return { name, distance: route.distance, points, line, ...(heights && { heights, climb: route.climb ?? 0 }) };
}

// account: from createAccount, for sign-in, the Garmin connection and place
// names. share: from createShare, for links.
export function createExport({ account, share }) {
  const dialog = $("export-dialog");
  const note = $("export-note");
  const msg = $("export-msg");
  const send = $("export-send");
  const done = $("export-done");
  const gpx = $("export-gpx");
  const connect = $("export-connect");
  const signIn = $("export-signin");
  const linkBtn = $("export-link");
  const linkBox = $("export-link-box");
  const card = $("export-route");
  const nameInput = $("export-name");
  const garmin = account.garmin;
  // { points: [[lat, lon]...], heights?, climb?, distance, kind? (loop, art, p2p; none on older
  // favourites), shape?, share (the route as favourites keep it) }
  let route = null;
  let place = "";
  let status = { connected: false, canSendCourses: false };
  let sent = false;
  // Sent before: the course's name in Garmin Connect now (they may have
  // renamed it there), so Send gives way to a note instead of making a
  // second course. Garmin can't take a course off a watch, nor update one
  // there (an update arrives as a second course: tested 2026-11-19), so
  // not sending twice is the only way to avoid duplicates.
  let already = null;
  let line = ""; // the route's line id, the same one favourites use
  let raw = []; // its points as [lon, lat], as favourites keep them
  let cameWith = null; // the name it came with (a saved or shared route's)
  let lookup = null; // the check for an earlier send, while it runs
  const sentHere = new Map(); // line id → course name, shown until the check on opening answers
  let link = null; // { id, url } once the route on show has one
  let copied = false; // and whether it's on the clipboard
  let making = false;

  $("export-garmin").hidden = !GARMIN_BASE;

  const say = (text) => { msg.textContent = text; };

  // ----- the route's name -----
  // The route as favourites keep it, to look its name up by (account.nameOf).
  const keyRoute = () => route.share ?? { raw };
  // Its own name: given it here or in Saved, or the one it came with.
  function nameNow() {
    const own = account.nameOf(keyRoute());
    return (own !== undefined ? own : cameWith) || null;
  }
  // Takes on its name as it is now, for the card, the course and the file;
  // true if that changed it. A link made under the old name keeps it (the
  // name is part of a link), so Copy link makes a new one.
  function takeName() {
    const name = nameNow();
    if (name === (route.name ?? null)) return false;
    if (name) {
      route.name = name;
      if (route.share) route.share.name = name;
    } else {
      delete route.name;
      if (route.share) delete route.share.name;
    }
    link = null;
    copied = false;
    return true;
  }
  // The route card (UI.md "Route card"), as the save sheet's: drawn when
  // the route, its place or its name changes, not on every render, so the
  // pencil keeps the focus.
  function renderCard() {
    card.innerHTML = routeCard({ raw, distance: route.distance, kind: route.kind, shape: route.shape, place, name: route.name });
  }

  // Lays the dialog out for where things stand. The primary always goes to
  // what you can do now: Send when connected, otherwise Download GPX.
  function render() {
    const signedIn = account.signedIn();
    const ready = !!GARMIN_BASE && signedIn && status.connected && status.canSendCourses;
    note.classList.toggle("on", sent || !!already);
    // Garmin's Courses API: courses sent this way sync to the watch.
    if (sent) note.textContent = "Sent to Garmin Connect. It goes to your watch at its next sync.";
    else if (already) note.textContent = `Already in Garmin Connect as “${already}”`;
    else if (!signedIn) note.textContent = "Sign in to send routes to your watch";
    else if (!status.connected) note.textContent = "Send routes to your watch";
    else if (!status.canSendCourses) note.textContent = "Courses are switched off for Runthe in Garmin Connect";
    else note.textContent = `Saves as a course called “${courseName(route, place)}”`;
    signIn.hidden = signedIn;
    connect.hidden = !signedIn || status.connected;
    send.hidden = !ready || sent || !!already;
    done.hidden = !sent && !already;
    // Courses off: say how to fix it, as the account menu does.
    if (signedIn && status.connected && !status.canSendCourses && !sent && !already) say(COURSES_OFF);
    else if (msg.textContent === COURSES_OFF) say(""); // a fresh check found them back on
    const gpxIsMain = !ready && !sent && !already;
    gpx.classList.toggle("btn-primary", gpxIsMain);
    gpx.classList.toggle("btn-secondary", !gpxIsMain);
    // Download GPX and Copy link side by side when both are secondary
    $("export-pair").classList.toggle("two", !gpxIsMain);
    renderLink();
  }

  // Copy link: busy while the link's made, then "Link copied" and a box
  // with the link and what it means (UI.md, Link box).
  function renderLink() {
    linkBtn.hidden = !route?.share;
    linkBtn.setAttribute("aria-busy", making);
    linkBtn.innerHTML = making ? `<span class="spin" aria-hidden="true"></span>Making link…`
      : copied ? "Link copied" : "Copy link";
    linkBox.hidden = !link;
    if (!link) return;
    $("export-link-url").textContent = link.url.replace(/^https?:\/\//, "");
    $("export-link-note").innerHTML = !copied ? "Copy the link above to share it."
      : account.signedIn() ? `Anyone with the link can open this route. You'll find it in <a href="./links/">Shared links</a>, in the account menu.`
      : "Anyone with the link can open this route. It lasts a year after it was last opened. Sign in before sharing to keep links for good.";
  }

  async function copyLink() {
    if (making || !route?.share) return;
    const r = route;
    say("");
    making = true;
    renderLink();
    const job = share.make(r.share, place);
    // Safari lets a page copy only while the tap is fresh, so the copy
    // starts now, with the link to come (a ClipboardItem can wait for it).
    let early = Promise.resolve(false);
    if (window.ClipboardItem && navigator.clipboard?.write) {
      try {
        early = navigator.clipboard.write([new ClipboardItem({
          "text/plain": job.then(({ url }) => new Blob([url], { type: "text/plain" })),
        })]).then(() => true, () => false);
      } catch {} // this browser's ClipboardItem won't wait: copied below instead
    }
    try {
      const made = await job;
      let ok = await early;
      if (!ok) ok = await (navigator.clipboard?.writeText(made.url).then(() => true, () => false) ?? false);
      if (route === r) {
        link = made;
        copied = ok;
      }
    } catch (err) {
      console.error(err);
      if (route === r) say(err.status === 429 ? "That's a lot of links for now. Try again later."
        : "Couldn't make a link. Check your connection and try again.");
    } finally {
      making = false;
      if (route === r) renderLink();
    }
  }

  async function open(r) {
    // A route's own name (2026-12-08), from wherever it's exported: a
    // saved one's is known by its id or its line, whichever mode shows
    // it; one not saved may have been named here before (2026-12-09), or
    // come with a name (a shared link's). It names the Garmin course and
    // the GPX file, and goes with Copy link.
    // A copy, so a rename here changes only the dialog's (not the mode's route).
    r = { ...r, share: r.share && { ...r.share } };
    route = r;
    raw = r.points.map(([lat, lon]) => [lon, lat]);
    cameWith = r.name ?? null;
    delete r.name;
    takeName();
    dialog.dataset.view = "main";
    sent = false;
    link = null;
    copied = false;
    making = false; // a link still being made is for the route before
    line = lineId(encodeLine(raw));
    already = sentHere.get(line) ?? null;
    lookup = null;
    say("");
    place = account.knownPlace(r.points[0]);
    status = garmin.lastStatus();
    renderCard();
    render();
    if (!dialog.open) dialog.showModal();
    // Fill in what wasn't known yet: the place name and a fresh status.
    account.placeOf(r.points[0]).then((p) => { if (route === r && p && p !== place) { place = p; renderCard(); render(); } });
    if (GARMIN_BASE && account.signedIn()) {
      // Sent before, from here or elsewhere, and still in Garmin Connect?
      // Asked on every opening, alongside the status, so a course deleted
      // or renamed in Garmin Connect meanwhile shows. A failed check
      // (undefined) leaves things as they were.
      const l = line;
      lookup = garmin.sentCourse(l).then((s) => (s.sent ? s.name : null)).catch(() => undefined);
      lookup.then((name) => {
        if (name === undefined) return;
        if (name) sentHere.set(l, name);
        else sentHere.delete(l);
        if (route === r && !sent) { already = name; render(); }
      });
      status = await garmin.check();
      if (route === r) render();
    }
  }

  async function sendCourse() {
    if (send.getAttribute("aria-busy") === "true") return;
    say("");
    send.setAttribute("aria-busy", "true");
    send.innerHTML = `<span class="spin" aria-hidden="true"></span>Sending…`;
    try {
      // Tapped before the check for an earlier send came back: wait for it.
      if (lookup && await lookup) return;
      const name = courseName(route, place);
      await garmin.sendCourse(courseOf(route, name, line));
      sentHere.set(line, name);
      sent = true;
    } catch (err) {
      console.error(err);
      if (err.reason === "not_connected") {
        status = { connected: false, canSendCourses: false };
        say("Garmin isn't connected any more. Connect again to send this route.");
      } else if (err.reason === "courses_off") {
        status = { connected: true, canSendCourses: false };
      } else {
        say(sendFailed(err));
      }
    } finally {
      send.removeAttribute("aria-busy");
      send.textContent = "Send to Garmin Connect";
      render();
    }
  }

  // Connecting leaves for Garmin's page, which would lose the routes on
  // screen, so the route waits on the device and the dialog reopens on return.
  async function connectGarmin() {
    if (connect.getAttribute("aria-busy") === "true") return;
    say("");
    connect.setAttribute("aria-busy", "true");
    connect.innerHTML = `<span class="spin" aria-hidden="true"></span>Opening Garmin…`;
    try {
      await garmin.beginConnect(route);
    } catch (err) {
      console.error(err);
      connect.removeAttribute("aria-busy");
      connect.textContent = "Connect";
      say("Couldn't start connecting. Check your connection and try again.");
    }
  }

  // Back from Garmin's page with a route waiting: reopen the dialog with it.
  garmin.onReturn((saved, message) => {
    if (!saved.points?.length) return false;
    open(saved).then(() => { if (message) say(message); });
    return true;
  });

  send.addEventListener("click", sendCourse);
  done.addEventListener("click", () => dialog.close());
  // Named with the place once it's known; tapped before its lookup is back
  // (or it failed), the name goes without it: "10.2 km 24 December.gpx".
  gpx.addEventListener("click", () => {
    const name = courseName(route, place);
    saveFile(new Blob([gpxText(route, name)], { type: "application/gpx+xml" }), `${fileName(name)}.gpx`);
  });
  // Saved routes changed while the dialog is open (a save that failed,
  // a rename on another device): its name as it is now.
  account.onFavouritesChange(() => {
    if (!dialog.open || !route) return;
    if (takeName()) renderCard();
    render();
  });

  // ----- Rename (2026-12-09, the user): any route, saved or not -----
  // The pencil on the route card opens the name view in the dialog, as the
  // save sheet's does (UI.md "Save sheet"): a saved route is renamed in
  // Saved; one not saved is named for its course, file and link, and keeps
  // the name if it's saved later (account.renameRoute).
  const pencil = () => card.querySelector(".route-rename");
  const showHint = () => { $("export-name-hint").textContent = nameHint(nameInput.value); };
  function openName() {
    dialog.dataset.view = "name";
    nameInput.value = route.name ?? "";
    showHint();
    nameInput.focus();
    nameInput.select();
  }
  function closeName() {
    dialog.dataset.view = "main";
    pencil()?.focus();
  }
  card.addEventListener("click", (e) => { if (e.target.closest(".route-rename") && route) openName(); });
  nameInput.addEventListener("input", showHint);
  $("export-name-back").addEventListener("click", closeName);
  $("export-name-close").addEventListener("click", () => dialog.close());
  $("export-name-form").addEventListener("submit", (e) => {
    e.preventDefault();
    // empty takes its own name away, as in Saved
    account.renameRoute(keyRoute(), nameInput.value.trim().replace(/\s+/g, " "));
    if (takeName()) renderCard();
    render();
    closeName();
  });
  linkBtn.addEventListener("click", copyLink);
  connect.addEventListener("click", connectGarmin);
  signIn.addEventListener("click", () => {
    const r = route;
    dialog.close();
    account.signIn(() => open(r));
  });
  $("export-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    connect.removeAttribute("aria-busy");
    connect.textContent = "Connect";
  });

  return { open };
}
