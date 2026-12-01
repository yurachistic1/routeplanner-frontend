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

// Wake the server while the user chooses their route. If this fails, the
// route request will show the error.
fetch(`${API_BASE}/warm`).catch(() => {});
