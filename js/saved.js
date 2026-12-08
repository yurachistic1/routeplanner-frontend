// Saved and lists (ROADMAP section 13, built 2026-12-08; UI.md "Save
// sheet", "Lists" and "Row menu"). Favourites became Saved: the bookmark
// saves a route at once, into All saved, and opens the save sheet, where
// it can go into one of your lists (or a new one). Saved opens on its lists
// (All saved first), and a list opens on its routes. A route's ⋯ (or a
// hold on phones, a right-click on laptops) opens its menu: Move to list…,
// Rename (its own name), Duplicate, Edit, Share link, Remove from saved; a
// list's: Rename, Share link, Delete list. The data is js/account.js's; the
// route viewer is Loop's (js/loop.js).
//
// Shared lists (section 13 (d)): a list's Share link opens the share list
// sheet, which makes its live link and copies it (js/listshare.js keeps it
// up to date); a shared list opened from its link (js/share.js) shows its
// routes in the viewer, with Save list in the list's heading.
//
// Page elements: #save-dialog (the sheet and its name view),
// #list-share-dialog, the Saved list's #saved-lists, #list-empty,
// #list-sub, and in its heading #saved-back, #lists-new, #save-list,
// #saved-more; #row-menu.

import { thumbnail, shapeLabel } from "./loop.js";
import { MAX_SHARED_ROUTES } from "./listshare.js";
import { linkNameTrouble } from "./share.js";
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
  chev: svg('<path d="m9.5 5 7 7-7 7"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 18, ' class="btn-plus" stroke-width="2.4"'),
  none: svg('<path d="M4 6h16M4 12h16M4 18h10"/>', 18),
  empty: svg(`<path d="${BOOKMARK}" stroke-linejoin="miter"/>`, 18),
  move: svg('<path d="M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1"/><path d="M2 13h10"/><path d="m9 16 3-3-3-3"/>'),
  copy: svg('<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>'),
  edit: svg('<path d="M4 20h4L19.3 8.7a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4 16v4z"/><path d="m13.5 6.5 4 4"/>'),
  link: svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'),
  unsave: svg(`<path d="${BOOKMARK}" stroke-linejoin="miter"/><path d="M15 10H9"/>`),
  rename: svg('<path d="M12 20h9"/><path d="M16.4 3.6a2 2 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  trash: svg('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'),
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const km = (m) => (m / 1000).toFixed(2);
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

// account: js/account.js; app: Loop's route viewer (js/loop.js); listShare:
// js/listshare.js.
export function createSaved({ account, app, listShare }) {
  // What the Saved list shows: "lists" (its lists, where Saved opens), or
  // one list's routes ("all", or a list's id). The viewer (account.viewList)
  // holds the routes of the list last opened that has any.
  let panel = "lists";

  // ----- the bookmark -----
  // Tapped on a route: saved at once (into All saved) and the sheet opens
  // to put it in a list; tapped again (filled), the sheet opens to move or
  // remove it. remove: how the route's mode removes it (A to B's).
  function bookmark(r, { remove } = {}) {
    if (!r) return;
    if (account.isFavourite(r)) return openSheet(r, { remove });
    account.saveRoute(r, () => openSheet(r, { justSaved: true, remove }));
  }

  // ----- the save sheet -----
  const dialog = $("save-dialog");
  let sheet = null; // { r, justSaved, remove, closing }
  let naming = null; // the name view: { mode: "new" | "rename", id?, fromSheet }

  function routeLine(r) {
    const kind = r.kind === "art" ? (r.shape ? shapeLabel(r.shape) : "GPS art") : r.kind === "loop" ? "loop" : "route";
    const place = account.knownPlace([r.raw[0][1], r.raw[0][0]]), name = account.nameOf(r);
    const what = name ? esc(name) : `${esc(kind)}${place ? ` · ${esc(place)}` : ""}`; // its own name, if it has one
    return `${thumbnail(r.raw, 40)}<div class="save-route-text"><b>${km(r.distance)}<small> km</small></b> <span>${what}</span></div>
      <button class="icon-btn close-btn route-rename" type="button" aria-label="Rename route">${ICON.rename}</button>`;
  }
  function renderSheet() {
    if (!sheet) return;
    const { r } = sheet;
    if (!account.isFavourite(r)) return dialog.open && !sheet.closing ? closeSheet() : undefined; // removed meanwhile
    $("save-route").innerHTML = routeLine(r); // its name, if renamed
    const list = account.listOf(r), name = list && account.listName(list);
    $("save-title").innerHTML = name
      ? `<span class="save-title-text">Saved in <span class="save-in">${esc(name)}</span></span>`
      : `<span class="save-badge">${ICON.bookmark}</span><span class="save-title-text">Saved</span>`;
    $("save-label").textContent = list ? "Move it to a list" : "Add it to a list";
    const pick = (id, label, note, pic) => `<button class="row-link save-pick" type="button" role="radio" aria-checked="${(list ?? null) === id}" data-list="${id ?? ""}">
      ${pic}<span class="pick-name"><span>${esc(label)}</span><small>${esc(note)}</small></span><span class="pick-radio" aria-hidden="true"></span></button>`;
    $("save-picks").innerHTML = pick(null, "No list", "Only in All saved", `<span class="pick-none" aria-hidden="true">${ICON.none}</span>`)
      + account.listsInfo().map((l) => pick(l.id, l.name, routesWord(l.routes.length), mosaic(l.routes))).join("");
    $("save-remove").hidden = sheet.justSaved;
  }
  function openSheet(r, { justSaved = false, remove } = {}) {
    sheet = { r, justSaved, remove };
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

  // Picking a list (or No list) moves the route there; the tick shows for
  // a moment and the sheet closes.
  let closing = 0;
  $("save-picks").addEventListener("click", (e) => {
    const b = e.target.closest(".save-pick");
    if (!b || !sheet) return;
    const list = b.dataset.list || null;
    account.setList(sheet.r, list);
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
  // A route's name that shared links will leave out says so as it's typed,
  // naming the characters (2026-12-08, the user); it's still kept, and
  // Garmin and the GPX take it as it is.
  function routeNameHint() {
    const trouble = linkNameTrouble($("list-name").value);
    if (!trouble) return hint("Leave it empty for no name.");
    // the characters bare, as some are quote marks themselves: "because of _ and @"
    const chars = trouble.chars?.slice(0, 3) ?? [];
    const why = trouble.address ? "as it looks like a web address"
      : `because of ${chars.length > 1 ? `${chars.slice(0, -1).join(" ")} and ${chars.at(-1)}` : chars[0]}`;
    hint(`Shared links will leave this name out, ${why}. Garmin and GPX files keep it.`);
  }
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
    if (panel !== "lists" && panel !== "all" && !account.listName(panel)) panel = "lists";
    const overview = panel === "lists";
    const viewing = account.viewList();
    const routes = overview ? [] : account.routesIn(panel);
    const showsRoutes = !overview && panel === viewing && routes.length > 0;
    listsEl.hidden = !overview;
    $("route-list").hidden = !showsRoutes;
    $("list-empty").hidden = overview || showsRoutes;
    $("saved-back").hidden = overview;
    $("lists-new").hidden = !overview;
    $("saved-more").hidden = overview || panel === "all";
    const title = overview ? "Saved" : panel === "all" ? "All saved" : account.listName(panel);
    $("list-title").textContent = title;
    $("saved-more").setAttribute("aria-label", `More for ${title}`);
    const sub = $("list-sub");
    sub.hidden = overview;
    if (!overview) sub.innerHTML = `${routesWord(routes.length)}${routes.length ? ` · <b>${total(routes)}</b> km` : ""}${listShare.linkOf(panel) ? " · Shared" : ""}`;
    // the button under the route that opens this list again (phones)
    $("list-toggle").textContent = viewing === "all" ? "All saved" : account.listName(viewing) ?? "All saved";
    if (overview) renderLists(viewing);
  }
  function renderLists(viewing) {
    const all = account.routesIn("all");
    const row = (id, name, routes) => {
      const named = id !== "all";
      return `<li class="route-cell" data-list="${id}"><button class="route-item list-item${id === viewing ? " selected" : ""}" data-list="${id}"${id === viewing ? ' aria-current="true"' : ""}>
        ${mosaic(routes)}
        <span class="li-name">${esc(name)}</span>
        <span class="li-meta">${routes.length ? `${routesWord(routes.length)} · <b>${total(routes)}</b> km` : "No routes yet"}${named && listShare.linkOf(id) ? " · Shared" : ""}</span>
      </button>${named
        ? `<button class="ri-action ri-more" data-list="${id}" aria-label="More for ${esc(name)}" aria-haspopup="menu">${ICON.more}</button>`
        : `<span class="li-chev" aria-hidden="true">${ICON.chev}</span>`}</li>`;
    };
    const html = row("all", "All saved", all) + account.listsInfo().map((l) => row(l.id, l.name, l.routes)).join("");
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
  $("saved-more").addEventListener("click", (e) => listMenu(panel, e.currentTarget, null, e));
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
      { act: "share", icon: "link", label: "Share link", run: () => onScreen(r, () => { $("download")?.click(); $("export-link")?.click(); }) },
      "-",
      { act: "remove", icon: "unsave", label: "Remove from saved", run: () => account.removeRoute(r) },
    ], at, item);
    if (m && fromKeyboard(e)) m.querySelector("button")?.focus();
  }
  function listMenu(id, at, item = null, e = null) {
    if (!id || id === "all" || !account.listName(id)) return;
    const m = openMenu([
      { act: "rename", icon: "rename", label: "Rename", run: () => openName({ mode: "rename", id }) },
      { act: "share", icon: "link", label: "Share link", run: () => openShare(id) },
      "-",
      { act: "delete", icon: "trash", label: "Delete list", run: () => {
        if (panel === id) panel = "lists";
        account.deleteList(id); // its routes stay in All saved; Undo brings it back
      } },
    ], at, item);
    if (m && fromKeyboard(e)) m.querySelector("button")?.focus();
  }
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

  // Rows with a menu have a ⋯ (All saved has none).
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
      if (!item || !hasMenu(item)) return; // All saved has none: the browser's own menu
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
    const name = account.listName(sharing.id);
    if (!name) return shareDialog.close(); // deleted meanwhile
    const routes = account.routesIn(sharing.id);
    $("list-share-list").innerHTML = `${mosaic(routes)}<div class="save-route-text"><b>${esc(name)}</b> <span>${routesWord(routes.length)}${routes.length ? ` · ${total(routes)} km` : ""}</span></div>`;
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
  // many and how far, and Save list, which makes it a list of your own
  // (account.saveList), then opens it in Saved.
  // Your own list's link is that list: "Your list", and Open in Saved
  // (2026-12-08, the user: Save list made a copy of it).
  const ownList = (sl) => {
    const list = listShare.listOfLink(sl.id);
    return list && account.listName(list) ? list : null;
  };
  function renderSharedList() {
    const sl = app.state.sharedList;
    $("save-list").hidden = !sl;
    if (!sl) return;
    const routes = app.state.routes, own = ownList(sl);
    const savedAs = !own && sl.savedAs && account.listName(sl.savedAs);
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
    if (sl.savedAs && account.listName(sl.savedAs)) return openInSaved(sl.savedAs);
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
    // Rename for a saved route r from elsewhere (the export dialog): the
    // name view on its own, over what opened it.
    renameRoute: (r) => openName({ mode: "route", r }),
    onRouteMenu,
    // the list the viewer holds, for Edit's name for a saved route ("Long runs #02")
    viewListName: () => (account.viewList() === "all" ? null : account.listName(account.viewList())),
  };
}
