// Garmin Connect, in the account menu: connect, see the status, disconnect.
// The Garmin service (routeplanner-backend cmd/garmin) does the OAuth work
// and keeps the tokens; this only talks to it with the Firebase sign-in
// token. Design: ROADMAP Phase 6, mockups in designs/garmin-connect.html.
//
// Page elements: #garmin (the Watch section, hidden where there's no
// service), #garmin-note, #garmin-connect, #garmin-disconnect, #garmin-msg,
// #signin-text.

// Live and staging each have a Garmin service, but share one Garmin app and
// its connections (Garmin gives us one app, with one redirect URL: live's), so
// connecting or disconnecting on one does it on both. The local frontend uses
// staging's: it's allowed back to http://localhost:5173 only, so not from
// other devices. Anywhere else has none, and shows nothing of Garmin.
const SERVICES = {
  "https://rnthe.com": "https://garmin-1068090158958.europe-west2.run.app",
  "https://staging.runthe.uk": "https://garmin-staging-1068090158958.europe-west2.run.app",
  "http://localhost:5173": "https://garmin-staging-1068090158958.europe-west2.run.app",
};
export const GARMIN_BASE = SERVICES[location.origin] ?? null;

const NOTE = "Send routes to your watch";
const PENDING = "runthe.pendingExport"; // what was being exported, while away connecting Garmin
const WAIT_MS = 60000; // for one answer; the service gives up on Garmin well before
const SENT_FOR_MS = 10 * 60000; // how long a list's route counts as in Garmin Connect before it's looked up again
// What ?garmin= means when the service sends people back.
const RESULTS = {
  declined: "Garmin wasn't connected. Try again, and allow access on Garmin's page.",
  expired: "That took too long. Try connecting again.",
  error: "Couldn't connect Garmin. Try again.",
};

const $ = (id) => document.getElementById(id);

// idToken: () => Promise<string>, the signed-in user's Firebase ID token.
export function createGarmin({ idToken }) {
  const section = $("garmin");
  const note = $("garmin-note");
  const connectBtn = $("garmin-connect");
  const disconnectBtn = $("garmin-disconnect");
  const msg = $("garmin-msg");
  let connected = false;
  let checked = false; // the status has been fetched for this user
  let holdMsg = false; // keep "how connecting went" for the menu opening on return

  // Coming back from Garmin: read and remove ?garmin= at once, so a reload
  // doesn't repeat it.
  const params = new URLSearchParams(location.search);
  let returned = params.get("garmin");
  if (returned) {
    params.delete("garmin");
    const q = params.toString();
    history.replaceState(null, "", location.pathname + (q ? `?${q}` : "") + location.hash);
  }

  if (GARMIN_BASE) {
    section.hidden = false;
    $("signin-text").textContent = "Save the routes you love and send them to your Garmin watch. Planning routes never needs an account.";
  }

  async function call(method, path, body) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), WAIT_MS);
    try {
      return await ask(method, path, body, ctrl.signal);
    } finally {
      clearTimeout(timer);
    }
  }
  async function ask(method, path, body, signal) {
    const res = await fetch(GARMIN_BASE + path, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${await idToken()}`,
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) {
      const err = new Error(`Garmin service: ${res.status}`);
      err.status = res.status;
      err.reason = (await res.json().catch(() => ({}))).reason; // not_connected, courses_off, rate_limited; sending: too_long, bad_course, garmin_refused, garmin_down
      throw err;
    }
    return res.json();
  }

  let last = { connected: false, canSendCourses: false }; // the latest status
  const returnHandlers = [];
  const inConnect = new Map(); // the line ids known to be in Garmin Connect -> when that was found out

  function show({ connected: on, canSendCourses = true }) {
    last = { connected: on, canSendCourses: on && canSendCourses };
    connected = on;
    if (!on) inConnect.clear(); // the service forgets what was sent with the connection
    checked = true;
    say("");
    note.textContent = on ? "Connected" : NOTE;
    note.classList.toggle("on", on);
    connectBtn.hidden = on;
    disconnectBtn.hidden = !on;
    if (on && !canSendCourses) {
      say("Courses are switched off for Runthe, so routes can't be sent. Turn them on in Garmin Connect's settings for Runthe, or disconnect and connect again with Courses on.");
    }
  }
  const say = (text) => { msg.textContent = text; };

  function setBusy(button, busy, label) {
    button.setAttribute("aria-busy", busy);
    button.innerHTML = busy ? `<span class="spin" aria-hidden="true"></span>${label}` : label;
  }

  async function refresh() {
    if (!GARMIN_BASE) return;
    try {
      show(await call("GET", "/status"));
    } catch (err) {
      console.error(err);
      checked = false;
      say("Couldn't check Garmin. Check your connection.");
    }
  }

  // Off to Garmin's consent page; the service sends them back here. That
  // loses what's on screen, so the sheet they left from gives what it needs
  // to open again (keep, any JSON), which waits on the device.
  async function beginConnect(keep = null) {
    try {
      sessionStorage.removeItem(PENDING); // one left from before, never come back to
      if (keep) sessionStorage.setItem(PENDING, JSON.stringify(keep));
    } catch {} // blocked or full storage: they'll come back to the account menu instead
    try {
      const { url } = await call("POST", "/connect", { returnTo: location.origin + location.pathname });
      location.assign(url);
    } catch (err) {
      takeKept();
      throw err;
    }
  }
  function takeKept() {
    try {
      const kept = JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
      sessionStorage.removeItem(PENDING);
      return kept;
    } catch {
      return null;
    }
  }

  async function connect() {
    if (connectBtn.getAttribute("aria-busy") === "true") return;
    say("");
    setBusy(connectBtn, true, "Opening Garmin…");
    try {
      await beginConnect();
    } catch (err) {
      console.error(err);
      setBusy(connectBtn, false, "Connect");
      say("Couldn't start connecting. Check your connection and try again.");
    }
  }

  async function disconnect() {
    if (disconnectBtn.getAttribute("aria-busy") === "true") return;
    say("");
    setBusy(disconnectBtn, true, "Disconnecting…");
    try {
      show(await call("POST", "/disconnect"));
    } catch (err) {
      console.error(err);
      say("Couldn't disconnect Garmin. Try again.");
    } finally {
      setBusy(disconnectBtn, false, "Disconnect");
    }
  }

  connectBtn.addEventListener("click", connect);
  disconnectBtn.addEventListener("click", disconnect);
  // Back from Garmin's page with the browser's back button: the page may be
  // restored as it was left, mid-"Opening Garmin…".
  addEventListener("pageshow", (e) => {
    if (e.persisted) setBusy(connectBtn, false, "Connect");
  });

  return {
    enabled: !!GARMIN_BASE,

    // Called when someone signs in or out. Returns true if they've just come
    // back from Garmin, so the account menu should open to show how it went.
    async userChanged(signedIn) {
      checked = false;
      connected = false;
      inConnect.clear();
      say("");
      if (!signedIn || !GARMIN_BASE) return false;
      await refresh();
      if (!returned) return false;
      const result = returned;
      returned = null;
      // The export dialog or the Export list sheet takes over if they left from there.
      const kept = takeKept();
      if (kept && returnHandlers.some((fn) => fn(kept, RESULTS[result]))) return false;
      if (RESULTS[result]) say(RESULTS[result]);
      holdMsg = true;
      return true;
    },

    // fn(kept, message) is offered the return from Garmin first, with what
    // was given to beginConnect; it returns true if it was its own.
    onReturn(fn) { returnHandlers.push(fn); },

    beginConnect,

    // The status as last checked, and a fresh check (which also updates the
    // account menu). A failed check counts as not connected.
    lastStatus: () => last,
    async check() {
      await refresh();
      return last;
    },

    // Uploads a route as a course: { name, distance (m), points: [[lat, lon], ...],
    // line (its line id, so it's remembered as sent) }.
    async sendCourse(course) {
      const made = await call("POST", "/courses", course);
      if (course.line) inConnect.set(course.line, Date.now());
      return made;
    },

    // Whether the route with this line id was sent before and is still in
    // Garmin Connect: { sent, name }.
    async sentCourse(line) {
      return call("GET", `/courses/sent?line=${line}`);
    },

    // Which of a list's routes were, as a Set of their line ids. Each one
    // that was costs a call to Garmin (200 a person a day), so those found
    // there in the last ten minutes aren't asked about again. Throws if the
    // service can't say: sending then could make second copies.
    async sentCourses(lines) {
      const toAsk = [...new Set(lines)].filter((l) => !(Date.now() - inConnect.get(l) < SENT_FOR_MS));
      for (let i = 0; i < toAsk.length; i += 1000) { // as many as the service takes at once
        const some = toAsk.slice(i, i + 1000), { sent } = await call("POST", "/courses/sent", { lines: some });
        for (const l of some) inConnect.delete(l);
        for (const l of sent) inConnect.set(l, Date.now());
      }
      return new Set(lines.filter((l) => inConnect.has(l)));
    },

    // Check again every time the account menu opens, so changes made in
    // Garmin Connect meanwhile (Courses switched off, Runthe removed) show.
    // Not on the opening right after coming back from Garmin, which has
    // just checked and is showing how it went.
    opened() {
      if (!GARMIN_BASE) return;
      if (holdMsg) { holdMsg = false; return; }
      refresh();
    },

    // Before deleting the account: Garmin requires telling them, as with
    // Disconnect. Throws if that can't be done, so nothing is deleted.
    async beforeDelete() {
      if (!GARMIN_BASE) return;
      const { connected: still } = await call("POST", "/disconnect");
      if (still) throw new Error("Garmin still connected");
      connected = false;
    },

    get connected() { return connected; },
  };
}
