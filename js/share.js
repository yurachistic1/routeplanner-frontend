// Sharing a route by link (ROADMAP §6, question 14; the backend's share.go).
// Copy link in the Export dialog (js/export.js) keeps the route on the
// server and gets back a short link, https://r.rnthe.com/<id>, which chat
// apps show with a picture of the route. Opening it comes back to the app
// as /#s=<id>, and openShared puts the route in loop mode's route viewer.
// Signed in, the links are listed on the Shared links page (links/,
// js/links.js) to delete; signed out, a link lasts a year after it was
// last opened.
//
// A list in Saved can be shared too (2026-12-08, ROADMAP section 13 (d);
// the backend's sharelist.go), signed in: https://r.rnthe.com/l/<id>, which
// comes back as /#l=<id>. Its link is live (js/listshare.js sends the list
// again as it changes), and openSharedList shows its routes in the route
// viewer, where anyone can save them, or the whole list, as their own.

import { SHARE_BASE } from "./api.js";
import { comesBack } from "./geometry.js";

const auth = (token) => (token ? { Authorization: `Bearer ${token}` } : {});

// An error with the server's answer, or none if it couldn't be reached.
async function failure(res) {
  const err = new Error(res ? `Share request failed (${res.status})` : "Couldn't reach the server");
  err.status = res?.status ?? 0;
  return err;
}

async function call(method, path, { token = null, body } = {}) {
  let res;
  try {
    res = await fetch(`${SHARE_BASE}${path}`, {
      method,
      headers: { ...auth(token), ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  } catch {
    throw await failure(null);
  }
  if (!res.ok) throw await failure(res);
  return res.status === 204 ? null : res.json();
}

// The signed-in person's links, newest first: [{ id, url, image, title,
// kind, distance, created }]; a list's has kind "list", and list (its id in
// Saved), routes (how many) and sum (what it was last sent as).
export async function listShares(token) {
  return (await call("GET", "/shares", { token })).shares;
}
// id: a route's link's; a list's is "l/<id>"
export const deleteShare = (token, id) => call("DELETE", `/shares/${id}`, { token });
// All of them, when they delete their account.
export const deleteAllShares = (token) => call("DELETE", "/shares", { token });

// Whether a link keeps a route's own name: the share service leaves out
// one with characters other than letters, numbers, marks, emoji and a few
// signs, or that reads as a web address (cleanName and webAddress in the
// backend's share.go: keep these in step). Null if it keeps it, else why
// not: { chars: the characters it won't take } or { address: true }.
const LINK_CHAR = /[\p{L}\p{N}\p{Mn}\p{So}\u200d '’\-–&,.()!?#+\/:]/u;
const WEB_ADDRESS = /[\p{L}\p{N}]\.\p{L}{2}|www|https?|\/\/|@/iu;
export function linkNameTrouble(name) {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n) return null;
  const chars = [...new Set([...n].filter((c) => !LINK_CHAR.test(c)))];
  if (chars.length) return { chars };
  return WEB_ADDRESS.test(n) ? { address: true } : null;
}
// The hint under a route's name as it's typed, in the save sheet's and the
// export dialog's Rename: a name that shared links will leave out says so,
// naming the characters (2026-12-08, the user); it's still kept, and
// Garmin and the GPX take it as it is.
export function nameHint(name) {
  const trouble = linkNameTrouble(name);
  if (!trouble) return "Leave it empty for no name.";
  // the characters bare, as some are quote marks themselves: "because of _ and @"
  const chars = trouble.chars?.slice(0, 3) ?? [];
  const why = trouble.address ? "as it looks like a web address"
    : `because of ${chars.length > 1 ? `${chars.slice(0, -1).join(" ")} and ${chars.at(-1)}` : chars[0]}`;
  return `Shared links will leave this name out, ${why}. Garmin and GPX files keep it.`;
}

// A shared route, as it was kept (storedRoute in js/account.js, plus place).
export const fetchShared = (id) => call("GET", `/share/${id}`);

// Keeps a list ({ list, name, routes, sum, update }; js/listshare.js) and
// returns its link: { id, url, skipped }. update: only if it's shared (404 if not).
export const sendList = (token, body) => call("POST", "/share-list", { token, body });
// A shared list: { name, routes } (each route as fetchShared's).
export const fetchSharedList = (id) => call("GET", `/share-list/${id}`);

// account: from createAccount, for who's signed in and how routes are kept.
export function createShare({ account }) {
  // who + line → the request under way, so a double tap asks once. Made
  // links aren't remembered after that: one may be deleted meanwhile (on
  // the Shared links page in another tab), and asking again is cheap, as
  // the server gives the same person the same link for the same route.
  const making = new Map();

  // Keeps route ({ raw, distance, kind?, shape?, surface?, climb?, elevation?,
  // elevationStep? }, as favourites have them) and returns its link.
  // place: the start's area name, for the preview.
  async function make(route, place = "") {
    const data = account.storedRoute(route);
    const key = `${account.uid() ?? ""} ${data.line}`;
    if (!making.has(key)) {
      const job = account.idToken().then((token) => call("POST", "/share", { token, body: { ...data, ...(place && { place }) } }));
      making.set(key, job);
      const done = () => making.delete(key);
      job.then(done, done);
    }
    return making.get(key);
  }

  // The link in the address, if any, taken out of it: { list, id }, list
  // true for a list's (#l=<id>), false for a route's (#s=<id>).
  function linkInAddress() {
    const m = location.hash.match(/^#([sl])=([0-9A-Za-z]{8,12})$/);
    if (m) history.replaceState(history.state, "", location.pathname + location.search);
    return m ? { list: m[1] === "l", id: m[2] } : null;
  }

  // Opens a shared route in loop mode's route viewer (app: createLoopMode's),
  // shown in the shared link's own view (js/main.js "shared"), named in the
  // top bar as the Export dialog and Shared links name it, without the
  // distance, which shows under it: "Loop from Regent's Park", "Route from
  // King's Cross" (A to B), "Heart from Paddington" (GPS art). wanted():
  // whether the view is still showing once the route is in (a mode chosen
  // meanwhile left it). Resolves to whether it was shown.
  async function openShared(id, app, { wanted = () => true } = {}) {
    try {
      const kept = await fetchShared(id);
      if (!wanted()) return false;
      const route = account.viewerRoute(kept);
      if (kept.place) account.rememberPlace([route.start[1], route.start[0]], kept.place);
      const what = route.kind === "loop" ? (comesBack(route.raw) ? "Out and back" : "Loop") : route.kind === "art" ? (route.shape ? route.shape[0].toUpperCase() + route.shape.slice(1) : "GPS art") : "Route";
      // the name it was shared with, if it has one
      const name = kept.name ? kept.name : kept.place ? `${what} from ${kept.place}` : `Shared ${what === "Loop" || what === "Route" || what === "Out and back" ? what.toLowerCase() : `${what} route`}`;
      await app.showRoutes([route], { start: route.start, shared: name });
      return true;
    } catch (err) {
      console.error(err);
      app.toast(err.status === 410 ? "The person who shared this route has deleted its link."
        : err.status === 404 ? "This link has expired, so its route can't be shown."
        : "Couldn't open the shared route. Check your connection and try again.");
      return false;
    }
  }

  // Opens a shared list in loop mode's route viewer, in the shared link's
  // own view as a route's: its routes, newest first as its owner has them,
  // under the list's name, each to save (a copy of your own) or edit, and
  // Save list for them all (js/saved.js). Nothing says who shared it.
  // wanted and what it resolves to: as openShared's.
  async function openSharedList(id, app, { wanted = () => true } = {}) {
    try {
      const kept = await fetchSharedList(id);
      if (!wanted()) return false;
      if (!kept.routes?.length) {
        app.toast("There are no routes in this shared list yet.");
        return false;
      }
      const routes = kept.routes.map((k) => {
        const r = account.viewerRoute(k);
        if (k.place) account.rememberPlace([r.start[1], r.start[0]], k.place);
        return r;
      });
      await app.showRoutes(routes, { start: routes[0].start, sharedList: { id, name: kept.name || "Shared list" } });
      account.namePlaces(routes);
      return true;
    } catch (err) {
      console.error(err);
      app.toast(err.status === 410 ? "The person who shared this list has deleted its link."
        : err.status === 404 ? "There's no list at this link. Check it's complete."
        : "Couldn't open the shared list. Check your connection and try again.");
      return false;
    }
  }

  return { make, linkInAddress, openShared, openSharedList };
}
