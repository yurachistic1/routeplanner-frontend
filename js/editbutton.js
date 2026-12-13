// The Edit button (2026-12-07, the user: how to edit a found route wasn't
// clear). A map pill, "Edit" with the shelf's Edit icon, where A to B and
// Edit have Undo, Redo and Clear (above the panel's right end; on laptops
// the map's bottom-right corner), on the route on screen in Loop (found
// routes and a shared link's), Favourites and GPS art. It opens that route
// in the Edit mode, as Edit this route does there, without the choice.
// If Edit holds a route already, it asks first, every time (saved or not,
// changed or not, so it always behaves the same way): a card like Edit's
// choice saying what's being edited and what happens to it, then "Edit
// <this one> instead" or Cancel. A saved route is edited in place, so the
// Edit button asks before that too (the user, 2026-12-13: it went straight
// in, past the card that says so): "You're about to edit", its name, what
// editing does to it, then Edit this route, Edit a copy (duplicated in
// Saved first, and the copy edited) or Cancel. Both at once: the held
// route's card, a line on the saved one, and Edit a copy instead. UI.md
// "Map pill" and "Every control".

import { offerName, SAVED_FATE, copyBusy } from "./p2p.js";
import { $ } from "./ui.js";

// routeOnScreen(mode): the route on offer in that mode, or null (main.js);
// edit: the Edit mode (js/p2p.js: holding, heldRoute, openOffer);
// favourites: idOf (the saved route a route is) and duplicate (main.js);
// currentMode, setMode: js/modes.js.
export function createEditButton({ routeOnScreen, edit, favourites, currentMode, setMode }) {
  const btn = $("edit-route"), dialog = $("edit-swap");
  if (!btn || !dialog) return;
  let asked = null; // the route on offer while the question is open
  let copyLabel = "Edit a copy";
  // Into Edit with the map where it is (Edit frames the route itself),
  // then the route opened: Edit took it as it came in (js/modes.js
  // prepare). how.copyId: Edit a copy's copy, opened in its place.
  const go = (how) => {
    setMode("edit", { stay: true });
    edit.openOffer(how);
  };
  btn.addEventListener("click", () => {
    const offer = routeOnScreen(currentMode());
    if (!offer) return;
    const held = edit.heldRoute();
    const saved = !!favourites.idOf(offer.route);
    if (!held && !saved) return go();
    asked = offer;
    const name = offerName(offer);
    const also = $("edit-swap-also");
    if (held) {
      $("edit-swap-title").textContent = "You're editing";
      $("edit-swap-name").textContent = held.title;
      const km = `${(held.distance / 1000).toFixed(2)} km`;
      $("edit-swap-note").textContent = held.saved
        ? `${km}, in your saved routes. Every change you've made is saved, so you can switch without losing anything.`
        : `${km}, not saved. If you edit another route, this one and your changes to it will be lost. To keep it, Cancel, then save or export it first.`;
      $("edit-swap-go").textContent = `Edit ${name} instead`;
    } else {
      $("edit-swap-title").textContent = "You're about to edit";
      $("edit-swap-name").textContent = name;
      $("edit-swap-note").textContent = SAVED_FATE;
      $("edit-swap-go").textContent = "Edit this route";
    }
    // emptied when hidden, as a description reads hidden text too
    also.textContent = held && saved ? `${name} is one of your saved routes. Your edits will change it as you make them. To keep the original too, edit a copy.` : "";
    also.hidden = !(held && saved);
    copyLabel = held ? "Edit a copy instead" : "Edit a copy";
    copyBusy($("edit-swap-copy"), false, copyLabel);
    $("edit-swap-copy").hidden = !saved;
    dialog.showModal();
  });
  dialog.addEventListener("close", () => { asked = null; });
  $("edit-swap-go").addEventListener("click", () => {
    dialog.close();
    go();
  });
  // Edit a copy: the copy made in Saved (just after the original, in its
  // list) before going in; if that fails the toast says so and the
  // question stays
  $("edit-swap-copy").addEventListener("click", async () => {
    const b = $("edit-swap-copy"), o = asked;
    if (!o || b.getAttribute("aria-busy") === "true") return;
    copyBusy(b, true);
    const id = await favourites.duplicate(o.route);
    copyBusy(b, false, copyLabel);
    if (!id || asked !== o) return; // failed, or cancelled meanwhile
    dialog.close();
    go({ copyId: id });
  });
  $("edit-swap-cancel").addEventListener("click", () => dialog.close());
  // a tap on the dim round the card is Cancel too, as the export dialog's
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
}
