// Saved and lists (ROADMAP section 13, built 2026-12-08; UI.md "Save
// sheet", "Lists" and "Row menu"). Favourites became Saved: the bookmark
// saves a route at once, into My routes, and opens the save sheet, where
// it can go into one of your lists (or a new one). Saved opens on its lists
// (My routes first), and a list opens on its routes. A route is in one
// list; My routes is a list like the others (2026-12-09, the user: it was
// All saved, holding every route). A route's ⋯ (or a hold on phones, a
// right-click on laptops) opens its menu: Move to list…, Rename (its own
// name), Duplicate, Edit, Export, Share link, Remove from saved; a list's: Rename,
// Export (a zip of GPX files, js/listexport.js), Share link, Delete list
// (asking first: its routes go with it). The data is js/account.js's; the
// route viewer is Loop's (js/loop.js).
//
// Shared lists (section 13 (d)): a list's Share link opens the share list
// sheet, which makes its live link and copies it (js/listshare.js keeps it
// up to date); a shared list opened from its link (js/share.js) shows its
// routes in the viewer, with Save list in the list's heading, and Export in
// its ⋯.
//
// Page elements: #save-dialog (the sheet and its name view),
// #list-share-dialog, #list-delete (Delete list's question), the Saved list's #saved-lists, #list-empty,
// #list-sub, and in its heading #saved-back, #lists-new, #save-list,
// #saved-more; #row-menu.

import { MINE } from "./account.js";
import { thumbnail, routeCard } from "./loop.js";
import { MAX_SHARED_ROUTES } from "./listshare.js";
import { nameHint } from "./share.js";
import { $, unfold } from "./ui.js";

const HOLD_MS = 450; // a press this long on a row opens its menu (touch)
const CLOSE_AFTER_MS = 450; // a list picked in the sheet: its dot shows, then it closes

const svg = (paths, size = 20, extra = "") => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${paths}</svg>`;
// The bookmark (2026-12-08, the user: sharper and deeper than Lucide's):
// near-square top corners, sharp joins, the notch cut 5.5 deep.
const BOOKMARK = "M19 21l-7-5.5L5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1z";
const ICON = {
  bookmark: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${BOOKMARK}" stroke-linejoin="miter"/></svg>`,
  more: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>`,
  plus: svg('<path d="M12 5v14M5 12h14"/>', 18, ' class="btn-plus" stroke-width="2.4"'),
  empty: svg(`<path d="${BOOKMARK}" stroke-linejoin="miter"/>`, 18),
  move: svg('<path d="M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1"/><path d="M2 13h10"/><path d="m9 16 3-3-3-3"/>'),
  copy: svg('<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>'),
  edit: svg('<path d="M4 20h4L19.3 8.7a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4 16v4z"/><path d="m13.5 6.5 4 4"/>'),
  link: svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
  export: svg('<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/>'),
  unsave: svg(`<path d="${BOOKMARK}" stroke-linejoin="miter"/><path d="M15 10H9"/>`),
  rename: svg('<path d="M12 20h9"/><path d="M16.4 3.6a2 2 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  trash: svg('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'),
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const routesWord = (n) => (n === 0 ? "No routes yet" : n === 1 ? "1 route" : `${n} routes`);
const total = (routes) => (routes.reduce((s, r) => s + r.distance, 0) / 1000).toFixed(1);
const phone = () => matchMedia("(max-width: 899px)").matches;
const body = document.body;

// A list's picture: its newest routes' shapes, up to four in a square;
// one route fills it; an empty list shows a faint bookmark.
function mosaic(routes, cls = "") {
  const four = routes.slice(0, 4);
  if (!four.length) return `<span class="mosaic none${cls}" aria-hidden="true">${ICON.empty}</span>`;
  const size = four.length === 1 ? 44 : 22;
  return `<span class="mosaic${four.length === 1 ? " one" : ""}${cls}" aria-hidden="true">${four.map((r) => `<span>${thumbnail(r.raw, size)}</span>`).join("")}</span>`;
}

// A list on a card, for the Share list and Export list sheets (UI.md
// "Route card"): its mosaic, and its name over how much is in it, as its
// row in Saved (2026-12-21, the user: on one line phones cut the km off).
export const listCard = (name, routes) => `${mosaic(routes)}<div class="save-list-text"><span class="li-name">${esc(name)}</span><span class="li-meta">${listMeta(routes)}</span></div>`;
// How much: "18 routes · 288.2 km", or for some of a list's routes "5 of 18 routes · 49.2 km".
export const listMeta = (some, all = some) => `${some.length === all.length ? "" : `${some.length} of `}${routesWord(all.length)}${some.length ? ` · <b>${total(some)}</b> km` : ""}`;

// account: js/account.js; app: Loop's route viewer (js/loop.js); listShare:
// js/listshare.js; listExport: js/listexport.js.
export function createSaved({ account, app, listShare, listExport }) {
  // What the Saved list shows: "lists" (its lists, where Saved opens), or
  // one list's routes (its id, MINE for My routes). The viewer
  // (account.viewList) holds the routes of the list last opened that has any.
  let panel = "lists";

  // ----- the bookmark -----
  // Tapped on a route: saved at once (into My routes) and the sheet opens
  // to put it in a list; tapped again (filled), the sheet opens to move or
  // remove it. remove: how the route's mode removes it (A to B's);
  // follows: the route on screen follows it, every change saved to it (A to
  // B's and Edit's), which the sheet says (the user, 2026-12-13).
  function bookmark(r, { remove, follows = false } = {}) {
    if (!r) return;
    if (account.isFavourite(r)) return openSheet(r, { remove, follows });
    account.saveRoute(r, () => openSheet(r, { justSaved: true, remove, follows }));
  }

  // ----- the save sheet -----
  const dialog = $("save-dialog");
  let sheet = null; // { r, justSaved, remove, follows, closing }
  let naming = null; // the name view: { mode: "new" | "rename", id?, fromSheet }

  // the route card (its own name, if it has one), as the export dialog's
  const routeLine = (r) => routeCard({ ...r, place: account.knownPlace([r.raw[0][1], r.raw[0][0]]), name: account.nameOf(r) });
  function renderSheet() {
    if (!sheet) return;
    const { r } = sheet;
    if (!account.isFavourite(r)) return dialog.open && !sheet.closing ? closeSheet() : undefined; // removed meanwhile
    $("save-route").innerHTML = routeLine(r); // its name, if renamed
    // My routes, where it's saved to, keeps the bookmark's disc
    const list = account.listOf(r) ?? MINE, mine = list === MINE;
    $("save-title").innerHTML = `${mine ? `<span class="save-badge">${ICON.bookmark}</span>` : ""}<span class="save-title-text">Saved in <span class="save-in">${esc(account.listName(list))}</span></span>`;
    $("save-label").textContent = mine ? "Add it to a list" : "Move it to a list";
    const pick = (l) => `<button class="row-link save-pick" type="button" role="radio" aria-checked="${list === l.id}" data-list="${esc(l.id)}">
      ${mosaic(l.routes)}<span class="pick-name"><span>${esc(l.name)}</span><small>${routesWord(l.routes.length)}</small></span><span class="pick-radio" aria-hidden="true"></span></button>`;
    $("save-picks").innerHTML = account.listsInfo().map(pick).join("");
    $("save-remove").hidden = sheet.justSaved;
    $("save-follows").hidden = !sheet.follows;
  }
  function openSheet(r, { justSaved = false, remove, follows = false } = {}) {
    sheet = { r, justSaved, remove, follows };
    naming = null;
    dialog.dataset.view = "main";
    renderSheet();
    if (!dialog.open) dialog.showModal();
    // the start's area name, once it's known
    account.placeOf([r.raw[0][1], r.raw[0][0]]).then(() => { if (sheet?.r === r) $("save-route").innerHTML = routeLine(r); });
  }
  function closeSheet() {
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener("close", () => {
    clearTimeout(closing);
    sheet = null;
    naming = null;
  });
  // a tap on the dim round the card closes it, as the other sheets'
  dialog.addEventListener("click", (e) => { if (e.target === dialog) closeSheet(); });
  $("save-close").addEventListener("click", closeSheet);
  $("name-close").addEventListener("click", closeSheet);

  // Picking a list (My routes too) moves the route there; the tick shows
  // for a moment and the sheet closes.
  let closing = 0;
  $("save-picks").addEventListener("click", (e) => {
    const b = e.target.closest(".save-pick");
    if (!b || !sheet) return;
    account.setList(sheet.r, b.dataset.list);
    renderSheet();
    sheet.closing = true;
    clearTimeout(closing);
    closing = setTimeout(closeSheet, CLOSE_AFTER_MS);
  });
  $("save-new").addEventListener("click", () => openName({ mode: "new", fromSheet: true }));
  // Rename at the end of the route's line (2026-12-08, the user): the name
  // view, as the row menu's Rename, with Back to the sheet.
  $("save-route").addEventListener("click", (e) => {
    if (e.target.closest(".route-rename") && sheet) openName({ mode: "route", r: sheet.r, fromSheet: true });
  });
  $("save-remove").addEventListener("click", () => {
    if (!sheet) return;
    const { r, remove } = sheet;
    closeSheet();
    if (remove) remove();
    else account.removeRoute(r);
  });

  // ----- naming a list: new, from the sheet or Saved; or a rename -----
  // how.mode: "new" (a list), "rename" (list how.id) or "route" (naming saved route how.r)
  function openName(how) {
    naming = how;
    const route = how.mode === "route", renaming = how.mode === "rename" || route;
    dialog.dataset.view = "name";
    $("name-title").textContent = route ? "Rename route" : renaming ? "Rename list" : "New list";
    $("name-back").hidden = !how.fromSheet;
    $("name-go").textContent = renaming ? "Rename" : "Make the list";
    const input = $("list-name");
    input.value = route ? account.nameOf(how.r) ?? "" : renaming ? account.listName(how.id) ?? "" : "";
    if (route) routeNameHint();
    else hint(how.fromSheet ? "This route goes into it." : renaming ? "" : "Add routes to it from their ⋯ menu, or when you save them.");
    if (!dialog.open) dialog.showModal();
    input.focus();
    if (renaming) input.select();
  }
  function hint(text, error = false) {
    const h = $("name-hint");
    h.textContent = text;
    h.hidden = !text;
    h.classList.toggle("error", error);
    $("list-name").classList.toggle("error", error);
  }
  // a route's name: what shared links will make of it, as it's typed (share.js)
  const routeNameHint = () => hint(nameHint($("list-name").value));
  $("list-name").addEventListener("input", () => {
    if (naming?.mode === "route") return routeNameHint();
    if ($("name-hint").classList.contains("error")) hint("");
  });
  $("name-back").addEventListener("click", () => {
    naming = null;
    dialog.dataset.view = "main";
    renderSheet();
  });
  $("name-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("list-name").value.trim().replace(/\s+/g, " ");
    const how = naming;
    if (how?.mode === "route") { // empty takes its name away
      account.renameRoute(how.r, name);
      if (!how.fromSheet || !sheet) return closeSheet();
      // from the save sheet: back to it, showing the new name
      naming = null;
      dialog.dataset.view = "main";
      return renderSheet();
    }
    if (!name) return hint("Give the list a name.", true);
    if (how?.mode === "rename") {
      account.renameList(how.id, name);
      return closeSheet();
    }
    const id = account.createList(name);
    if (how?.fromSheet && sheet) {
      // the route goes into it; the sheet shows it chosen, then closes
      account.setList(sheet.r, id);
      naming = null;
      dialog.dataset.view = "main";
      renderSheet();
      sheet.closing = true;
      closing = setTimeout(closeSheet, CLOSE_AFTER_MS);
      return;
    }
    closeSheet();
  });

  // ----- the Saved list: its lists, or one list's routes -----
  const listsEl = $("saved-lists");
  let listsHtml = ""; // what renderLists last drew
  function renderPanel() {
    const on = !!app.state.favourites;
    body.classList.toggle("saved-lists-view", on && panel === "lists");
    if (!on) {
      for (const id of ["saved-lists", "list-empty", "list-sub", "saved-back", "lists-new", "saved-more"]) $(id).hidden = true;
      $("route-list").hidden = false;
      return renderSharedList();
    }
    $("save-list").hidden = true;
    // a list deleted meanwhile: back to the lists
    if (panel !== "lists" && !account.hasList(panel)) panel = "lists";
    const overview = panel === "lists";
    const viewing = account.viewList();
    const routes = overview ? [] : account.routesIn(panel);
    const showsRoutes = !overview && panel === viewing && routes.length > 0;
    listsEl.hidden = !overview;
    $("route-list").hidden = !showsRoutes;
    $("list-empty").hidden = overview || showsRoutes;
    $("saved-back").hidden = overview;
    $("lists-new").hidden = !overview;
    $("saved-more").hidden = overview;
    const title = overview ? "Saved" : account.listName(panel);
    $("list-title").textContent = title;
    $("saved-more").setAttribute("aria-label", `More for ${title}`);
    const sub = $("list-sub");
    sub.hidden = overview;
    if (!overview) sub.innerHTML = `${routesWord(routes.length)}${routes.length ? ` · <b>${total(routes)}</b> km` : ""}${listShare.linkOf(panel) ? " · Shared" : ""}`;
    if (overview) renderLists(viewing);
  }
  // My routes first, while it's there (account.hasList: it has routes, or
  // a name or link of its own), then yours; each with its ⋯.
  function renderLists(viewing) {
    const row = ({ id, name, routes }) => `<li class="route-cell" data-list="${esc(id)}"><button class="route-item list-item${id === viewing ? " selected" : ""}" data-list="${esc(id)}"${id === viewing ? ' aria-current="true"' : ""}>
        ${mosaic(routes)}
        <span class="li-name">${esc(name)}</span>
        <span class="li-meta">${routes.length ? `${routesWord(routes.length)} · <b>${total(routes)}</b> km` : "No routes yet"}${listShare.linkOf(id) ? " · Shared" : ""}</span>
      </button><button class="ri-action ri-more" data-list="${esc(id)}" aria-label="More for ${esc(name)}" aria-haspopup="menu">${ICON.more}</button></li>`;
    const html = account.listsInfo().filter((l) => l.id !== MINE || account.hasList(MINE)).map(row).join("");
    // drawn again only if it changed, so rows unfolding (or hovered) stay
    if (html !== listsHtml) listsEl.innerHTML = listsHtml = html;
  }
  // The one showing, Saved's lists or a list's routes, unfolding (ui.js).
  const unfoldShown = () => unfold(panel === "lists" ? listsEl : $("route-list"));
  // Opens a list: its routes in the list, and in the viewer if it has any
  // (staying on the route on screen if it's in it).
  function openList(id) {
    panel = id;
    account.viewListOf(id);
    renderPanel();
    $("route-list").scrollTop = 0;
    unfoldShown();
  }
  function backToLists() {
    panel = "lists";
    renderPanel();
    listsEl.scrollTop = 0;
    unfoldShown();
  }
  listsEl.addEventListener("click", (e) => {
    const more = e.target.closest(".ri-more");
    if (more) return listMenu(more.dataset.list, more, more.closest(".route-cell")?.querySelector(".route-item"), e);
    const item = e.target.closest(".list-item");
    if (item) openList(item.dataset.list);
  });
  $("saved-back").addEventListener("click", backToLists);
  $("lists-new").addEventListener("click", () => openName({ mode: "new" }));
  $("saved-more").addEventListener("click", (e) => (app.state.sharedList ? sharedListMenu(e.currentTarget, e) : listMenu(panel, e.currentTarget, null, e)));
  // The button under the route (phones) opens the list it's from.
  $("list-toggle").addEventListener("click", () => {
    if (!app.state.favourites) return;
    panel = account.viewList();
    renderPanel();
    unfoldShown();
  });

  // ----- menus -----
  const menu = $("row-menu");
  let menuFor = null; // { item: the row's button, anchor }
  let closedFrom = null; // the ⋯ whose press just closed its own menu: that tap doesn't open it again
  function openMenu(items, at, item = null) {
    if (at instanceof Element && at === closedFrom) {
      closedFrom = null;
      return null;
    }
    closeMenu();
    menu.innerHTML = items.map((it) => (it === "-" ? '<hr aria-hidden="true">'
      : `<button type="button" role="menuitem" data-act="${it.act}">${ICON[it.icon]}<span>${it.label}</span></button>`)).join("");
    menu._acts = Object.fromEntries(items.filter((it) => it !== "-").map((it) => [it.act, it.run]));
    menu.hidden = false;
    menuFor = { item, anchor: at instanceof Element ? at : null };
    item?.classList.add("held");
    // beside what opened it: under a button, right edges lined up (above
    // it if there's no room below); at the pointer for a right-click
    const w = menu.offsetWidth, h = menu.offsetHeight, m = 8;
    let x, y;
    if (at instanceof Element) {
      const a = at.getBoundingClientRect();
      x = a.right - w;
      y = a.bottom + 6 + h <= innerHeight - m ? a.bottom + 6 : a.top - 6 - h;
    } else {
      x = at.x + w <= innerWidth - m ? at.x : at.x - w;
      y = at.y + h <= innerHeight - m ? at.y : at.y - h;
    }
    menu.style.left = `${Math.max(m, Math.min(x, innerWidth - w - m))}px`;
    menu.style.top = `${Math.max(m, Math.min(y, innerHeight - h - m))}px`;
    return menu;
  }
  function closeMenu(focusBack = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    menuFor?.item?.classList.remove("held");
    if (focusBack) menuFor?.anchor?.focus();
    menuFor = null;
  }
  menu.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const run = menu._acts?.[b.dataset.act];
    closeMenu();
    run?.();
  });
  // anything else closes it: a tap elsewhere, Esc, the list scrolling, the window resizing
  document.addEventListener("pointerdown", (e) => {
    closedFrom = null;
    if (menu.hidden || menu.contains(e.target)) return;
    if (menuFor?.anchor?.contains(e.target)) closedFrom = menuFor.anchor;
    closeMenu();
  }, true);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) {
      e.stopImmediatePropagation();
      closeMenu(true);
    }
  }, true);
  for (const el of [$("route-list"), listsEl]) el.addEventListener("scroll", () => closeMenu(), { passive: true });
  addEventListener("resize", () => closeMenu());
  // Opened from the keyboard (Enter or Space on a ⋯), its first item takes the focus.
  const fromKeyboard = (e) => e?.detail === 0;

  // A saved route's menu. r: its route in the viewer (with i, its place there).
  function routeMenu(r, at, item, e) {
    const m = openMenu([
      { act: "move", icon: "move", label: "Move to list…", run: () => openSheet(r) },
      { act: "name", icon: "rename", label: "Rename", run: () => openName({ mode: "route", r }) },
      { act: "copy", icon: "copy", label: "Duplicate", run: () => duplicate(r) },
      { act: "edit", icon: "edit", label: "Edit", run: () => onScreen(r, () => $("edit-route")?.click()) },
      { act: "export", icon: "export", label: "Export", run: () => onScreen(r, () => $("download")?.click()) },
      { act: "share", icon: "link", label: "Share link", run: () => onScreen(r, () => { $("download")?.click(); $("export-link")?.click(); }) },
      "-",
      { act: "remove", icon: "unsave", label: "Remove from saved", run: () => account.removeRoute(r) },
    ], at, item);
    if (m && fromKeyboard(e)) m.querySelector("button")?.focus();
  }
  function listMenu(id, at, item = null, e = null) {
    if (!id || id === "lists" || !account.hasList(id)) return;
    // My routes can't be deleted while the lists can't be read: every
    // route would look as if it's in it
    const deletable = id !== MINE || account.listsRead();
    const m = openMenu([
      { act: "rename", icon: "rename", label: "Rename", run: () => openName({ mode: "rename", id }) },
      ...(account.routesIn(id).length ? [exportItem(() => ({ name: account.listName(id), routes: account.routesIn(id) }))] : []),
      { act: "share", icon: "link", label: "Share link", run: () => openShare(id) },
      ...(deletable ? ["-", { act: "delete", icon: "trash", label: "Delete list", run: () => askDelete(id) }] : []),
    ], at, item);
    if (m && fromKeyboard(e)) m.querySelector("button")?.focus();
  }

  // Export in a list's menu (2026-12-21): list() is what's in it, asked when tapped.
  const exportItem = (list) => ({ act: "export", icon: "export", label: "Export", run: () => {
    listExport.open(list());
  } });
  // A shared list opened from its link has a ⋯ too, for its Export.
  function sharedListMenu(at, e) {
    const m = openMenu([exportItem(() => ({ name: app.state.sharedList.name, routes: app.state.routes }))], at);
    if (m && fromKeyboard(e)) m.querySelector("button")?.focus();
  }

  // ----- deleting a list: its routes go with it (2026-12-09, the user) -----
  // A list with routes asks first (UI.md "Delete list question"), saying
  // how many go and that its link stops, if it has one; Undo in the message
  // bar brings it all back. An empty one is deleted at once, with Undo.
  const deleteDialog = $("list-delete");
  let deleting = null; // the list id the question is about
  function askDelete(id) {
    const routes = account.routesIn(id);
    if (!routes.length) return deleteList(id);
    deleting = id;
    $("list-delete-name").textContent = account.listName(id);
    const what = routes.length === 1 ? "Its route" : `Its ${routes.length} routes`;
    $("list-delete-note").textContent = `${what} (${total(routes)} km) will be removed from saved.${listShare.linkOf(id) ? " Its share link will stop working." : ""}`;
    deleteDialog.showModal();
  }
  function deleteList(id) {
    if (panel === id) panel = "lists";
    if (!account.deleteList(id)) renderPanel();
  }
  $("list-delete-go").addEventListener("click", () => {
    const id = deleting;
    deleteDialog.close();
    if (id) deleteList(id);
  });
  $("list-delete-cancel").addEventListener("click", () => deleteDialog.close());
  // a tap on the dim round the card is Cancel too, as the Edit button's question
  deleteDialog.addEventListener("click", (e) => { if (e.target === deleteDialog) deleteDialog.close(); });
  deleteDialog.addEventListener("close", () => { deleting = null; });
  // The route on screen first (phones: the list closes), then what was asked.
  function onScreen(r, then) {
    const i = app.state.routes.findIndex((x) => x.id === r.id);
    if (i < 0) return;
    if (i !== app.state.index) app.show(i);
    if (phone()) body.classList.remove("list-open");
    then();
  }
  // The copy lands just after its original (account.js), and is shown.
  async function duplicate(r) {
    const id = await account.duplicate(r);
    if (!id) return;
    const i = app.state.routes.findIndex((x) => x.id === id);
    if (i >= 0) app.show(i);
  }

  // The ⋯ on a route row (js/loop.js draws it in Saved, where the bookmark is elsewhere).
  function onRouteMenu(r, button, e) {
    routeMenu(r, button, button.closest(".route-cell")?.querySelector(".route-item"), e);
  }

  // Rows with a menu have a ⋯ (every list's, and saved routes' in Saved).
  const hasMenu = (item) => !!item.closest(".route-cell")?.querySelector(".ri-more");
  // Holding a row (touch) or right-clicking it opens its menu, routes and
  // lists alike. A hold that moves (a scroll) isn't one; the tap that ends
  // a hold doesn't open the route as well.
  function holdable(container, open) {
    let timer = 0, start = null, held = false;
    const cancel = () => { clearTimeout(timer); start = null; };
    container.addEventListener("pointerdown", (e) => {
      held = false;
      if (e.pointerType === "mouse" || !app.state.favourites) return;
      const item = e.target.closest(".route-item");
      if (!item || e.target.closest(".ri-action") || !hasMenu(item)) return;
      start = { x: e.clientX, y: e.clientY };
      clearTimeout(timer);
      timer = setTimeout(() => {
        held = true;
        start = null;
        navigator.vibrate?.(12);
        // beside the row's ⋯, so it doesn't open under the finger
        open(item, item.closest(".route-cell")?.querySelector(".ri-action") ?? item);
      }, HOLD_MS);
    });
    container.addEventListener("pointermove", (e) => {
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel();
    });
    for (const ev of ["pointerup", "pointercancel", "pointerleave"]) container.addEventListener(ev, cancel);
    container.addEventListener("scroll", cancel, { passive: true });
    container.addEventListener("click", (e) => {
      if (!held) return;
      held = false;
      e.stopPropagation();
      e.preventDefault();
    }, true);
    container.addEventListener("contextmenu", (e) => {
      if (!app.state.favourites) return;
      const item = e.target.closest(".route-item");
      if (!item || !hasMenu(item)) return; // none here: the browser's own menu
      e.preventDefault();
      if (held || menuFor?.item === item) return; // the hold opened it already (Android sends this on a long press too)
      open(item, { x: e.clientX, y: e.clientY });
    });
  }
  holdable($("route-list"), (item, at) => {
    const r = app.state.routes[+item.dataset.i];
    if (r) routeMenu(r, at, item);
  });
  holdable(listsEl, (item, at) => listMenu(item.dataset.list, at, item));

  // Esc in a list goes back to the lists first (not out of Saved).
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !app.state.favourites || panel === "lists" || document.querySelector("dialog[open]")) return;
    if (phone() && !body.classList.contains("list-open")) return;
    e.stopImmediatePropagation();
    backToLists();
  }, true);

  // ----- sharing a list (UI.md "Share list sheet") -----
  // Copy link makes the list's live link (or sends it again, if it's
  // shared) and copies it; the box under it shows the link and what it means.
  const shareDialog = $("list-share-dialog");
  let sharing = null; // { id, making, copied, url, skipped, error }
  function renderShare() {
    if (!sharing) return;
    if (!account.hasList(sharing.id)) return shareDialog.close(); // deleted meanwhile
    const name = account.listName(sharing.id);
    const routes = account.routesIn(sharing.id);
    $("list-share-list").innerHTML = listCard(name, routes);
    const tooMany = routes.length > MAX_SHARED_ROUTES;
    const url = sharing.url ?? listShare.linkOf(sharing.id)?.url;
    const copy = $("list-share-copy");
    copy.disabled = tooMany;
    copy.setAttribute("aria-busy", sharing.making);
    copy.innerHTML = sharing.making ? `<span class="spin" aria-hidden="true"></span>Making link…` : sharing.copied ? "Link copied" : "Copy link";
    const skipped = sharing.skipped ? `${sharing.skipped === 1 ? "1 route" : `${sharing.skipped} routes`} couldn't go in the link.` : "";
    $("list-share-msg").textContent = tooMany ? `A shared list can have up to ${MAX_SHARED_ROUTES} routes, and this one has ${routes.length}.` : sharing.error ?? skipped;
    $("list-share-box").hidden = !url;
    if (!url) return;
    $("list-share-url").textContent = url.replace(/^https?:\/\//, "");
    $("list-share-note").innerHTML = `${sharing.url && !sharing.copied ? "Copy the link above to share it. " : ""}Anyone with the link can see this list and save its routes. It changes as the list does, and stops if you delete the list, or the link in <a href="./links/">Shared links</a>.`;
  }
  function openShare(id) {
    sharing = { id, making: false, copied: false, url: null, skipped: 0, error: null };
    renderShare();
    if (!shareDialog.open) shareDialog.showModal();
  }
  async function copyListLink() {
    const s = sharing;
    if (!s || s.making) return;
    Object.assign(s, { making: true, copied: false, error: null, skipped: 0 });
    renderShare();
    const job = listShare.share(s.id);
    // Safari lets a page copy only while the tap is fresh, so the copy
    // starts now, with the link to come (as Export's Copy link)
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
      Object.assign(s, { url: made.url, skipped: made.skipped, copied: ok });
    } catch (err) {
      console.error(err);
      s.error = err.status === 429 ? "That's a lot of changes to shared lists for now. Try again later."
        : "Couldn't make a link. Check your connection and try again.";
    } finally {
      s.making = false;
      if (sharing === s) renderShare();
    }
  }
  $("list-share-copy").addEventListener("click", copyListLink);
  $("list-share-close").addEventListener("click", () => shareDialog.close());
  shareDialog.addEventListener("click", (e) => { if (e.target === shareDialog) shareDialog.close(); });
  shareDialog.addEventListener("close", () => { sharing = null; });

  // ----- a shared list, opened from its link -----
  // Its routes are in the viewer (js/share.js); the list's heading has how
  // many and how far, a ⋯ for its Export, and Save list, which makes it a
  // list of your own (account.saveList), then opens it in Saved.
  // Your own list's link is that list: "Your list", and Open in Saved
  // (2026-12-08, the user: Save list made a copy of it).
  const ownList = (sl) => {
    const list = listShare.listOfLink(sl.id);
    return list && account.hasList(list) ? list : null;
  };
  function renderSharedList() {
    const sl = app.state.sharedList;
    $("save-list").hidden = !sl;
    $("saved-more").hidden = !sl;
    if (!sl) return;
    $("saved-more").setAttribute("aria-label", `More for ${sl.name}`);
    const routes = app.state.routes, own = ownList(sl);
    const savedAs = !own && sl.savedAs && account.hasList(sl.savedAs) && account.listName(sl.savedAs);
    // every route in a list of yours already: said from the start, no Save list
    const allIn = !own && !savedAs && (sl.allIn || account.allInLists(routes));
    const sub = $("list-sub");
    sub.hidden = false;
    const stayed = savedAs && sl.stayed ? ` (${sl.stayed === 1 ? "1 was" : `${sl.stayed} were`} in another list already)` : "";
    const done = own ? " · Your list" : savedAs ? ` · Saved as ${esc(savedAs)}${stayed}` : allIn ? " · All of them are in your lists already" : "";
    sub.innerHTML = `${routesWord(routes.length)} · <b>${total(routes)}</b> km${done}`;
    $("save-list").innerHTML = own || savedAs ? "Open in Saved" : `${ICON.empty}Save list`;
    $("save-list").hidden = allIn;
  }
  $("save-list").addEventListener("click", () => {
    const sl = app.state.sharedList;
    if (!sl) return;
    const own = ownList(sl);
    if (own) return openInSaved(own);
    if (sl.savedAs && account.hasList(sl.savedAs)) return openInSaved(sl.savedAs);
    account.saveList(sl.name, app.state.routes, ({ id, stayed }) => {
      Object.assign(sl, { savedAs: id, stayed, allIn: !id });
      renderPanel();
    });
  });
  // Saved, open on one of your lists.
  function openInSaved(list) {
    panel = list;
    account.viewListOf(list);
    document.querySelector('#modebar [data-mode="favourites"]')?.click();
  }

  // ----- keeping up -----
  account.onFavouritesChange(() => {
    renderPanel();
    if (dialog.open && dialog.dataset.view === "main") renderSheet();
    renderShare();
  });
  listShare.onChange(() => {
    renderPanel();
    renderShare();
  });
  // Loop's bookmark under the route (Loop, Saved).
  $("fav").addEventListener("click", () => bookmark(account.shownRoute()));

  return {
    bookmark,
    openSheet,
    // Saved opens on its lists the first time, then as it was left.
    async enter() {
      await account.showFavourites();
      renderPanel();
      unfoldShown();
    },
    // js/loop.js: after the list is drawn, and a route row's ⋯
    listRendered: renderPanel,
    onRouteMenu,
    // the list the viewer holds, for Edit's name for a saved route ("Long runs #02", "My routes #05")
    viewListName: () => account.listName(account.viewList()),
  };
}
