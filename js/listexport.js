// Exporting a list (ROADMAP section 14, L; UI.md "Export list sheet"): the
// routes selected (all of them, to begin with) as GPX files in a zip, each
// as Export would make it on its own (its name, its heights); one alone
// comes as its GPX file. Or, where there's a Garmin service, sent to Garmin
// Connect as courses (2026-12-21, the user). From a list's menu in Saved, or
// a shared list's (js/saved.js).
//
// Garmin takes one course at a time, so they're sent one after another. A
// course goes to the watch by itself and can't be taken off it from here
// (tested 2026-11-19), hence the question before sending, at most MAX_SEND
// at a time, and never a route that's in Garmin Connect already: that's
// asked again just before sending, and if it can't be, nothing is sent.
//
// A route shown on its own has its heights and its start's area name looked
// up on the way (js/routeinfo.js, js/account.js); the routes of a list may
// never have been shown, so whatever they lack is looked up here, from the
// moment the sheet opens, the selected ones' first. The download (or the
// sending) waits only for what its own routes lack.
//
// Page elements: #list-export-dialog and its #list-export-* parts, and the
// question's #list-send and its #list-send-* parts.

import { COURSES_OFF, courseName, courseOf, fileName, gpxText, saveFile } from "./export.js";
import { GARMIN_BASE } from "./garmin.js";
import { routeWords, thumbnail, toExport } from "./loop.js";
import { encodeLine, lineId } from "./polyline.js";
import { hasProfile } from "./profile.js";
import { heightsAlong, keptProfile } from "./routeinfo.js";
import { listCard, listMeta } from "./saved.js";
import { $ } from "./ui.js";
import { makeZip } from "./zip.js";

const HEIGHTS_AT_ONCE = 4; // routes whose heights are asked for together
const HEIGHTS_WAIT_MS = 20000; // for all of them; after that they go without, as Export's do
const COUNT_FROM = 4; // this many place names to look up (one a second) says how far it's got
const MAX_SEND = 20; // routes sent to Garmin at a time (the user, 2026-12-21; Garmin's own limit is 50)

const routesWord = (n) => (n === 1 ? "1 route" : `${n} routes`);
const spin = (text) => `<span class="spin" aria-hidden="true"></span>${text}`;

// names, with those that come out the same told apart by a number, as file
// systems do: "Runthe Paddington 10.2 km (2)". Macs and Windows take "Loop"
// and "loop" for the same file.
function numbered(names) {
  const taken = new Set(), same = (name) => name.normalize("NFC").toLowerCase();
  return names.map((base) => {
    let name = base;
    for (let n = 2; taken.has(same(name)); n++) name = `${base} (${n})`;
    taken.add(same(name));
    return name;
  });
}

// Why sending stopped, and what to do. err: from js/garmin.js, as in Export.
function sendStopped(err) {
  switch (err.reason) {
    case "not_connected": return "Garmin isn't connected any more. Connect again to send these routes.";
    case "rate_limited": return "Garmin's limit is reached for now. Try again later, or download the GPX files.";
    case "garmin_down": return "Garmin Connect isn't answering just now. Try again in a few minutes.";
  }
  if (!err.status) return "Couldn't reach Runthe's Garmin service. Check your connection and try again.";
  if (err.status === 401) return "You've been signed out. Sign in again to send routes to your watch.";
  return "Something went wrong on our side. Try again in a moment.";
}
// These are about the one route: the rest still go.
const ROUTE_REFUSED = ["too_long", "bad_course", "garmin_refused"];

// account: js/account.js, for names, places, sign-in and the Garmin connection.
export function createListExport({ account }) {
  const garmin = account.garmin;
  const dialog = $("list-export-dialog");
  const rows = $("list-export-routes");
  const all = $("list-export-all");
  const go = $("list-export-go");
  const msg = $("list-export-msg");
  const note = $("list-export-note");
  const send = $("list-export-send");
  const done = $("list-export-done");
  const connect = $("list-export-connect");
  const signIn = $("list-export-signin");
  const question = $("list-send");
  let status = { connected: false, canSendCourses: false };
  // The list the sheet is open for, its routes known by their place in it (i):
  // { name, routes, names (their own names, or null), picked (Set of i),
  //   places (place key -> area name), noPlace (key -> where, still to look up),
  //   heights (i -> looked up), noHeights (Set of i, still to come),
  //   lines (their line ids), sent (Set of line ids known to be in Garmin Connect),
  //   busy (null, "download" or "send"), doing (the busy button's words, or
  //   null while names and heights are waited for), ids (the routes it's for),
  //   toName (names to look up when it began), justSent (how many), wake }
  let job = null;

  // ----- what routes ids lack -----
  const lacksPlace = (j, i) => !j.names[i] && j.noPlace.has(j.routes[i].place);
  const placesLacking = (j, ids) => new Set(ids.filter((i) => lacksPlace(j, i)).map((i) => j.routes[i].place)).size;
  const lacking = (j, ids) => ids.some((i) => j.noHeights.has(i) || lacksPlace(j, i));
  // Something came in (or was given up): the sheet shows it, and whatever waits looks again.
  function news(j) {
    if (job === j) render();
    j.wake?.();
  }
  // Until routes ids have all they need, or the sheet is closed (then false).
  async function complete(j, ids) {
    j.ids = ids;
    j.toName = placesLacking(j, ids);
    j.doing = null;
    render();
    while (job === j && lacking(j, ids)) await new Promise((r) => { j.wake = r; });
    return job === j;
  }
  // The selected routes, in the list's order.
  const picks = (j) => [...j.routes.keys()].filter((i) => j.picked.has(i));
  // Those of them not in Garmin Connect yet, a route that's in the list twice once.
  function toSend(j) {
    const lines = new Set(j.sent);
    return picks(j).filter((i) => !lines.has(j.lines[i]) && lines.add(j.lines[i]));
  }

  // How many of them are there already.
  const sentPicks = (j) => picks(j).filter((i) => j.sent.has(j.lines[i])).length;

  // Heights for the routes kept without them.
  async function askHeights(j) {
    const toAsk = new Set(j.noHeights);
    if (!toAsk.size) return;
    const timer = setTimeout(() => {
      toAsk.clear();
      j.noHeights.clear();
      news(j);
    }, HEIGHTS_WAIT_MS);
    const ask = async () => {
      while (toAsk.size && job === j) {
        const i = [...toAsk].find((x) => j.picked.has(x)) ?? [...toAsk][0];
        toAsk.delete(i);
        const h = await heightsAlong(j.routes[i].raw);
        if (!j.noHeights.has(i)) return; // given up meanwhile
        if (h) j.heights.set(i, keptProfile(h.elevation, h.elevationStep));
        j.noHeights.delete(i);
        news(j);
      }
    };
    await Promise.all(Array.from({ length: HEIGHTS_AT_ONCE }, ask));
    clearTimeout(timer);
  }

  // The start's area names for the routes with no name of their own. One
  // that can't be looked up ends it (no signal, most likely): the rest go
  // without, as in Export.
  async function askPlaces(j) {
    try {
      while (j.noPlace.size && job === j) {
        const i = [...j.picked].find((x) => lacksPlace(j, x));
        const key = i !== undefined ? j.routes[i].place : j.noPlace.keys().next().value;
        j.places.set(key, await account.placeInTurn(j.noPlace.get(key)));
        j.noPlace.delete(key);
        news(j);
      }
    } catch (err) {
      console.warn(err);
      j.noPlace.clear();
      news(j);
    }
  }

  // Whether Garmin is connected now, and which routes are there already.
  const canSend = () => !!GARMIN_BASE && account.signedIn() && status.connected && status.canSendCourses;
  async function askSent(j) {
    j.sent = await garmin.sentCourses(j.lines);
    if (job === j) render();
  }
  async function askGarmin(j) {
    if (!GARMIN_BASE || !account.signedIn()) return;
    status = await garmin.check();
    if (job !== j) return;
    render();
    // failing here is only the marks missing: Send asks again
    if (canSend()) await askSent(j).catch((err) => console.warn(err));
  }

  // ----- the sheet -----
  // The route's name, or what it is and where, as on the route card.
  const words = (j, i) => routeWords({ ...j.routes[i], name: j.names[i], place: j.places.get(j.routes[i].place) });
  const drawRows = (j) => {
    rows.innerHTML = j.routes.map((r, i) => `<button class="row-link save-pick" type="button" role="checkbox" data-i="${i}">
      ${thumbnail(r.raw, 36)}<span class="pick-name"><span class="pick-km">${(r.distance / 1000).toFixed(2)}<small> km</small><span class="pick-sent" hidden>Sent</span></span><small></small></span><span class="pick-box" aria-hidden="true"></span></button>`).join("");
    rows.scrollTop = 0;
  };
  // What a busy button says while names and heights are waited for.
  function waitingFor(j) {
    const left = placesLacking(j, j.ids);
    return j.toName >= COUNT_FROM && left ? `Finding place names, ${j.toName - left + 1} of ${j.toName}…` : "Getting ready…";
  }
  function render() {
    const j = job;
    if (!j) return;
    const n = j.picked.size;
    // the rows stay as they are, only what changed in them, so the scroll and the focus do too
    for (const row of rows.children) {
      const i = +row.dataset.i, text = row.querySelector(".pick-name > small"), now = words(j, i);
      row.setAttribute("aria-checked", j.picked.has(i));
      row.querySelector(".pick-sent").hidden = !(canSend() && j.sent.has(j.lines[i]));
      if (text.textContent !== now) text.textContent = now;
    }
    rows.setAttribute("aria-busy", !!j.busy);
    $("list-export-list").querySelector(".li-meta").innerHTML = listMeta(j.routes.filter((_, i) => j.picked.has(i)), j.routes);
    all.textContent = n === j.routes.length ? "Select none" : "Select all";
    all.disabled = !!j.busy;
    go.disabled = !n || j.busy === "send";
    go.setAttribute("aria-busy", j.busy === "download");
    go.innerHTML = j.busy === "download" ? spin(waitingFor(j)) : n === 1 ? "Download GPX" : "Download GPX files";
    if (GARMIN_BASE) renderGarmin(j);
  }

  // The Garmin Connect card and its button, laid out as Export's: the
  // primary is Send where that can be done, else Download GPX files.
  function renderGarmin(j) {
    const signedIn = account.signedIn(), ready = canSend(), n = j.picked.size, left = toSend(j).length, there = sentPicks(j);
    const allSent = ready && n > 0 && !left && !j.busy;
    note.classList.toggle("on", allSent);
    if (!signedIn) note.textContent = "Sign in to send routes to your watch";
    else if (!status.connected) note.textContent = "Send routes to your watch";
    else if (!status.canSendCourses) note.textContent = "Courses are switched off for Runthe in Garmin Connect";
    else if (allSent) {
      note.textContent = j.justSent ? `Sent ${routesWord(j.justSent)}. ${j.justSent === 1 ? "It goes" : "They go"} to your watch at its next sync.`
        : n === 1 ? "This route is in Garmin Connect already" : "These routes are in Garmin Connect already";
    } else if (left > MAX_SEND) note.textContent = `Up to ${MAX_SEND} routes can go at a time, and ${there ? `${left} are left` : `${n} are selected`}`;
    else if (left && there) note.textContent = `${there} of these ${there === 1 ? "is" : "are"} there already`;
    else note.textContent = n === 1 ? "Saves as a course" : "Each route saves as a course";
    signIn.hidden = signedIn;
    connect.hidden = !signedIn || status.connected;
    send.hidden = !ready || allSent;
    send.disabled = !left || left > MAX_SEND || j.busy === "download";
    send.setAttribute("aria-busy", j.busy === "send");
    send.innerHTML = j.busy === "send" ? spin(j.doing ?? waitingFor(j)) : "Send to Garmin Connect";
    done.hidden = !allSent;
    // Courses off: say how to fix it, as Export does.
    if (signedIn && status.connected && !status.canSendCourses) msg.textContent = COURSES_OFF;
    else if (msg.textContent === COURSES_OFF) msg.textContent = ""; // a fresh check found them back on
    go.classList.toggle("btn-primary", !ready);
    go.classList.toggle("btn-secondary", ready);
  }

  // Routes ids as Export takes them, each with its name as Export names it.
  const routesOf = (j, ids) => ids.map((i) => {
    const r = j.routes[i], route = toExport({ ...r, name: j.names[i], ...j.heights.get(i) });
    return { i, route, title: courseName(route, j.places.get(r.place) ?? "") };
  });

  // ----- Download GPX files -----
  // [{ name, text }], in the list's order.
  function filesOf(j, ids) {
    const those = routesOf(j, ids), names = numbered(those.map(({ title }) => fileName(title)));
    return those.map(({ route, title }, k) => ({ name: `${names[k]}.gpx`, text: gpxText(route, title) }));
  }

  async function download() {
    const j = job;
    if (!j || j.busy || !j.picked.size) return;
    j.busy = "download";
    msg.textContent = "";
    const ids = picks(j);
    try {
      if (!await complete(j, ids)) return; // the sheet was closed
      const files = filesOf(j, ids);
      if (files.length === 1) return saveFile(new Blob([files[0].text], { type: "application/gpx+xml" }), files[0].name);
      const zip = await makeZip(files);
      if (job === j) saveFile(zip, `${fileName(j.name)}.zip`);
    } catch (err) {
      console.error(err);
      if (job === j) msg.textContent = "Couldn't make the zip file. Try again.";
    } finally {
      j.busy = null;
      if (job === j) render();
    }
  }

  // ----- Send to Garmin Connect -----
  // Asks first (UI.md "Send list question"): true to go ahead.
  function ask(j, ids) {
    const n = ids.length, there = sentPicks(j);
    const twice = j.picked.size - n - there; // the same line more than once in the list
    $("list-send-name").textContent = j.name;
    $("list-send-note").textContent = `${routesWord(n)} (${(ids.reduce((m, i) => m + j.routes[i].distance, 0) / 1000).toFixed(1)} km) will save as ${n === 1 ? "a course and go" : "courses and all go"} to your watch at its next sync. Once there, ${n === 1 ? "it" : "they"} can only be deleted on the watch.`;
    $("list-send-there").hidden = !there && !twice;
    $("list-send-there").textContent = [there && `${there} already in Garmin Connect won't be sent again.`, twice && "A route that's in the list twice goes once."].filter(Boolean).join(" ");
    $("list-send-go").textContent = `Send ${routesWord(n)}`;
    question.returnValue = "";
    question.showModal();
    return new Promise((r) => question.addEventListener("close", () => r(question.returnValue === "send"), { once: true }));
  }

  async function sendList() {
    const j = job;
    if (!j || j.busy || !canSend() || !j.picked.size) return;
    j.busy = "send";
    j.doing = "Checking…";
    j.justSent = 0;
    msg.textContent = "";
    render();
    try {
      try {
        await askSent(j);
      } catch (err) {
        console.error(err);
        if (err.status === 401) msg.textContent = sendStopped(err);
        else msg.textContent = `Couldn't check which routes are in Garmin Connect already, so nothing was sent. ${err.status ? "That's a problem on our side: try again later." : "Check your connection and try again."}`;
        return;
      }
      const ids = job === j ? toSend(j) : [];
      if (!ids.length || ids.length > MAX_SEND) return; // the card says so
      if (!await ask(j, ids) || !await complete(j, ids)) return;
      await sendAll(j, ids);
    } finally {
      j.busy = null;
      if (job === j) render();
    }
  }
  // One after another, each marked as it's sent. Closing the sheet stops
  // after the one on its way.
  async function sendAll(j, ids) {
    // numbered among all the selected, so one sent earlier keeps its name to itself
    const chosen = routesOf(j, picks(j)), names = numbered(chosen.map(({ title }) => title));
    let went = 0, refused = 0;
    for (const [k, i] of ids.entries()) {
      j.doing = ids.length === 1 ? "Sending…" : `Sending ${k + 1} of ${ids.length}…`;
      render();
      const at = chosen.findIndex((c) => c.i === i);
      try {
        await garmin.sendCourse(courseOf(chosen[at].route, names[at], j.lines[i]));
        j.sent.add(j.lines[i]);
        went++;
      } catch (err) {
        console.error(err);
        if (job !== j) return;
        if (ROUTE_REFUSED.includes(err.reason)) {
          refused++;
          continue;
        }
        if (err.reason === "not_connected") {
          status = { connected: false, canSendCourses: false };
          j.sent = new Set(); // forgotten with the connection
        }
        if (err.reason === "courses_off") status = { connected: true, canSendCourses: false };
        else msg.textContent = `${went ? `${went} of ${routesWord(ids.length)} sent. ` : ""}${sendStopped(err)}`;
        return;
      }
      if (job !== j) return;
    }
    j.justSent = went;
    if (refused) {
      msg.textContent = `${refused === ids.length ? (refused === 1 ? "That route" : "Those routes") : `${refused} of ${routesWord(ids.length)}`} couldn't be sent: too long, or Garmin Connect turned ${refused === 1 ? "it" : "them"} down. Download the GPX and import it there instead.`;
    }
  }

  // Leaves for Garmin's page; the sheet opens again on the way back.
  async function connectGarmin() {
    const j = job;
    if (!j || connect.getAttribute("aria-busy") === "true") return;
    msg.textContent = "";
    connect.setAttribute("aria-busy", "true");
    connect.innerHTML = spin("Opening Garmin…");
    try {
      const routes = j.routes.map((r, i) => ({ ...r, name: j.names[i] ?? undefined }));
      await garmin.beginConnect({ list: { name: j.name, routes, picked: [...j.picked] } });
    } catch (err) {
      console.error(err);
      connectIdle();
      if (job === j) msg.textContent = "Couldn't start connecting. Check your connection and try again.";
    }
  }
  function connectIdle() {
    connect.removeAttribute("aria-busy");
    connect.textContent = "Connect";
  }
  garmin.onReturn(({ list }, message) => {
    if (!list?.routes?.length) return false;
    open(list);
    if (message) msg.textContent = message;
    return true;
  });

  rows.addEventListener("click", (e) => {
    const row = e.target.closest(".save-pick");
    if (!row || !job || job.busy) return;
    const i = +row.dataset.i;
    if (!job.picked.delete(i)) job.picked.add(i);
    job.justSent = 0;
    render();
  });
  all.addEventListener("click", () => {
    if (!job || job.busy) return;
    job.picked = new Set(job.picked.size === job.routes.length ? [] : job.routes.keys());
    job.justSent = 0;
    render();
  });
  go.addEventListener("click", download);
  send.addEventListener("click", sendList);
  done.addEventListener("click", () => dialog.close());
  connect.addEventListener("click", connectGarmin);
  signIn.addEventListener("click", () => {
    const { name, routes, picked } = job;
    dialog.close();
    account.signIn(() => open({ name, routes, picked }));
  });
  $("list-export-close").addEventListener("click", () => dialog.close());
  // a tap on the dim closes it, but not while routes are being sent
  dialog.addEventListener("click", (e) => { if (e.target === dialog && job?.busy !== "send") dialog.close(); });
  dialog.addEventListener("close", () => {
    if (dialog.open) return; // opened again before this came
    const j = job;
    job = null;
    j?.wake?.(); // a download or a send waiting stops
  });
  $("list-send-go").addEventListener("click", () => question.close("send"));
  $("list-send-cancel").addEventListener("click", () => question.close());
  question.addEventListener("click", (e) => { if (e.target === question) question.close(); });
  $("list-export-garmin").hidden = !GARMIN_BASE;
  // Back from Garmin's page with the browser's back button, the page as it was left.
  addEventListener("pageshow", (e) => { if (e.persisted) connectIdle(); });

  // name: the list's; routes: as the route viewer has them. Every route is
  // selected each time it opens, unless it's coming back from signing in or
  // connecting (picked: which were, by their place in the list).
  function open({ name, routes, picked = routes.keys() }) {
    const j = job = {
      name, routes, picked: new Set(picked), busy: null, doing: null, ids: [], toName: 0, justSent: 0, wake: null,
      // a saved route's own name, or the one it came with, as in Export
      names: routes.map((r) => {
        const own = account.nameOf(r);
        return (own !== undefined ? own : r.name) || null;
      }),
      places: new Map(), noPlace: new Map(),
      heights: new Map(), noHeights: new Set([...routes.keys()].filter((i) => !hasProfile(routes[i]))),
      lines: GARMIN_BASE ? routes.map((r) => lineId(encodeLine(r.raw))) : [], sent: new Set(),
    };
    routes.forEach((r, i) => {
      if (j.names[i]) return;
      const at = [r.start[1], r.start[0]], known = account.knownPlace(at);
      if (known) j.places.set(r.place, known);
      else j.noPlace.set(r.place, at);
    });
    status = garmin.lastStatus();
    $("list-export-list").innerHTML = listCard(name, routes);
    msg.textContent = "";
    connectIdle();
    drawRows(j);
    render();
    if (!dialog.open) dialog.showModal();
    askPlaces(j);
    askHeights(j).catch((err) => console.error(err));
    askGarmin(j);
  }

  return { open };
}
