// The backend, shared by every mode that asks it for routes. Its Cloud Run
// services are in Belgium (europe-west1) since 2026-12-01.

// Served from this machine or another device on the home network (e.g. a
// phone opening http://192.168.x.x:5173): use the backend on the same host.
const host = location.hostname;
const isLocal = ["localhost", "127.0.0.1"].includes(host)
  || /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) // private network IPs
  || host.endsWith(".local");

export const API_BASE = isLocal
  ? `http://${host}:8080`
  : host === "staging.runthe.uk"
    ? "https://routes-staging-1068090158958.europe-west1.run.app"
    : "https://routes-1068090158958.europe-west1.run.app";

// The leg service, for A to B (a Cloud Run service of its own, so legs
// never wait behind a loop or GPS art search). Locally the one backend
// serves legs too.
export const LEGS_BASE = isLocal
  ? `http://${host}:8080`
  : host === "staging.runthe.uk"
    ? "https://legs-staging-1068090158958.europe-west1.run.app"
    : "https://legs-1068090158958.europe-west1.run.app";

// The share service: making, opening and deleting shared links (js/share.js),
// and the links themselves (r.rnthe.com). It's in europe-west1 too, where
// Cloud Run maps custom domains. Locally the one backend serves it too.
export const SHARE_BASE = isLocal
  ? `http://${host}:8080`
  : host === "staging.runthe.uk"
    ? "https://share-staging-1068090158958.europe-west1.run.app"
    : "https://r.rnthe.com";

// A search (Loop's routes, GPS art) that may hear nothing back: out of
// signal a request can hang for minutes, the button spinning (the user,
// 2026-12-14). After slowMs onSlow() runs (the button says "Still
// working…"); with no answer begun by limitMs it's given up. Not sent at
// all where the browser knows it's offline. Fails with err.timedOut when
// given up; noAnswer(err) says it in words. A slow download once the
// answer has begun is left to finish.
export async function search(url, options, { slowMs, limitMs, onSlow }) {
  if (navigator.onLine === false) throw new Error("offline");
  const ctrl = new AbortController();
  const slow = setTimeout(onSlow, slowMs);
  const limit = setTimeout(() => ctrl.abort(), limitMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (err) {
    throw Object.assign(new Error("no answer"), { timedOut: ctrl.signal.aborted, cause: err });
  } finally {
    clearTimeout(slow);
    clearTimeout(limit);
  }
}
export function noAnswer(err) {
  if (navigator.onLine === false) return "You're offline. Check your connection and try again.";
  if (err?.timedOut) return "No answer from the server. Check your connection and try again.";
  return "Can't reach the server. Check your connection and try again.";
}

// What to say when a search's answer isn't routes. "No map data" only when
// the server says so: it refuses anything it doesn't take with a 422 too
// (a setting it doesn't know, from an app newer than it), and until
// 2026-12-27 that read as no map data (the user, in London). what: the
// search's name, for the console.
export async function refused(res, what) {
  const why = await res.text().catch(() => "");
  if (res.status === 422 && why.includes("no map data")) return "No map data here yet.";
  console.warn(`${what}: ${res.status} ${why.slice(0, 200)}`); // the code for us; people get words
  return "Something went wrong on our side. Try again in a moment?";
}

// Wake the server while the user chooses their route. If this fails, the
// route request will show the error.
fetch(`${API_BASE}/warm`).catch(() => {});
