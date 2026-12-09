// Shared lists, the owner's side (ROADMAP section 13 (d), 2026-12-08; the
// backend's sharelist.go). Share link in a list's menu in Saved (js/saved.js,
// its sheet) makes the list's link; the link is live, so whenever a shared
// list changes here (a route added, removed, renamed or changed in Edit,
// the list renamed) it's sent again, a few seconds after the last change.
//
// Which lists are shared, and a sum of what each was last sent as, come
// from the Shared links API when you sign in, so one changed since
// somewhere else (another device, or a copy of the app that doesn't know
// lists) is sent again then. Sending again only replaces a link that's
// there: one deleted on the Shared links page stays deleted, and is
// forgotten here. A list deleted here has its link deleted once its Undo
// has long gone (and at the next sign-in, if the page was closed first).

import { listShares, deleteShare, sendList } from "./share.js";

const SEND_AFTER_MS = 3000; // after the last change
const DELETE_AFTER_MS = 15000; // a deleted list's link: Undo lasts 5 s
export const MAX_SHARED_ROUTES = 100; // the share service's cap (shareListMaxRoutes)

// JSON with every object's keys in order, so the same list always sums the
// same, whichever way its fields were read or written.
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
  : JSON.stringify(v ?? null);

// What a list was sent as, in hex: its name and routes, not the routes'
// area names, which one device may know and another not.
async function sumOf({ name, routes }) {
  const data = canonical({ name, routes: routes.map(({ place: _, ...r }) => r) });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// account: js/account.js.
export function createListShare({ account }) {
  let who = null; // whose links these are (a uid), or null
  let links = new Map(); // list id -> { id, url, sum }: the lists shared
  let known = null; // the read of the Shared links API, for who
  let timer = 0;
  let busy = false, again = false;
  const going = new Map(); // list id -> the timer that deletes its link
  const watchers = [];
  const tell = () => { for (const f of watchers) f(); };

  // Signed in as someone else (or out): their links, read once.
  function whoChanged() {
    const uid = account.uid();
    if (uid === who) return;
    who = uid;
    links = new Map();
    for (const t of going.values()) clearTimeout(t);
    going.clear();
    known = null;
    if (!uid) return tell();
    // if it fails, nothing is sent until the next sign-in
    known = account.idToken().then(listShares).then((items) => {
      if (who !== uid) return;
      for (const it of items) if (it.kind === "list" && it.list) links.set(it.list, { id: it.id, url: it.url, sum: it.sum ?? "" });
      tell();
    });
    known.catch((err) => console.error(err));
  }

  // Any change to Saved: send the shared lists that changed, once it settles.
  function soon() {
    clearTimeout(timer);
    timer = setTimeout(sync, SEND_AFTER_MS);
  }

  async function sync() {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      await known;
      for (const [list, link] of [...links]) {
        if (!account.hasList(list)) {
          // deleted here (or before the page was last closed): its link
          // goes once there's no Undo; the lists must have been read to know
          if (account.listsRead() && !going.has(list)) going.set(list, setTimeout(() => dropLink(list), DELETE_AFTER_MS));
          continue;
        }
        clearTimeout(going.get(list));
        going.delete(list);
        const kept = account.keptList(list);
        if (kept.routes.length > MAX_SHARED_ROUTES) continue; // too long: the link keeps what it had
        const sum = await sumOf(kept);
        if (sum === link.sum) continue;
        try {
          await send(list, kept, sum, true);
        } catch (err) {
          if (err.status === 404) {
            links.delete(list); // deleted on the Shared links page
            tell();
          } else console.error(err); // sent with the next change
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      busy = false;
      if (again) {
        again = false;
        soon();
      }
    }
  }

  async function send(list, kept, sum, update) {
    const token = await account.idToken();
    const made = await sendList(token, { list, name: kept.name, routes: kept.routes, sum, update });
    links.set(list, { id: made.id, url: made.url, sum });
    tell();
    return made;
  }

  async function dropLink(list) {
    going.delete(list);
    const link = links.get(list);
    if (!link || account.hasList(list)) return;
    try {
      await deleteShare(await account.idToken(), `l/${link.id}`);
    } catch (err) {
      if (err.status !== 404) return console.error(err); // tried again at the next sign-in
    }
    links.delete(list);
    tell();
  }

  account.onFavouritesChange(() => {
    whoChanged();
    if (who) soon();
  });

  return {
    // Shares list (its id in Saved), or sends it again if it's shared:
    // resolves to { url, skipped } (skipped: routes the share service
    // wouldn't take).
    async share(list) {
      whoChanged();
      await known?.catch(() => {});
      const kept = account.keptList(list);
      if (!kept) throw new Error("no such list");
      account.keepList(list);
      const made = await send(list, kept, await sumOf(kept), false);
      return { url: made.url, skipped: made.skipped ?? 0 };
    },
    // The list's link, if it's shared: { id, url }.
    linkOf: (list) => links.get(list) ?? null,
    // The list of yours whose link this is (a link's id), or null: opening
    // your own list's link offers Open in Saved, not Save list (2026-12-08).
    listOfLink(id) {
      whoChanged();
      for (const [list, link] of links) if (link.id === id) return list;
      return null;
    },
    onChange(f) { watchers.push(f); },
  };
}
