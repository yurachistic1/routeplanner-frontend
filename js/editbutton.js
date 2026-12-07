// The Edit button (2026-12-07, the user: how to edit a found route wasn't
// clear). A map pill, "Edit" with the shelf's Edit icon, where A to B and
// Edit have Undo, Redo and Clear (above the panel's right end; on laptops
// the map's bottom-right corner), on the route on screen in Loop (found
// routes and a shared link's), Favourites and GPS art. It opens that route
// in the Edit mode, as Edit this route does there, without the choice.
// If Edit holds a route already, it asks first, every time (saved or not,
// changed or not, so it always behaves the same way): a card like Edit's
// choice saying what's being edited, then "Edit <this one> instead" or
// Cancel. UI.md "Map pill" and "Every control".

import { offerName } from "./p2p.js";
import { $ } from "./ui.js";

// routeOnScreen(mode): the route on offer in that mode, or null (main.js);
// edit: the Edit mode (js/p2p.js: holding, heldRoute, openOffer);
// currentMode, setMode: js/modes.js.
export function createEditButton({ routeOnScreen, edit, currentMode, setMode }) {
  const btn = $("edit-route"), dialog = $("edit-swap");
  if (!btn || !dialog) return;
  // Into Edit with the map where it is (Edit frames the route itself),
  // then the route opened: Edit took it as it came in (js/modes.js prepare).
  const go = () => {
    setMode("edit", { stay: true });
    edit.openOffer();
  };
  btn.addEventListener("click", () => {
    const offer = routeOnScreen(currentMode());
    if (!offer) return;
    const held = edit.heldRoute();
    if (!held) return go();
    $("edit-swap-name").textContent = held.title;
    const km = `${(held.distance / 1000).toFixed(2)} km`;
    $("edit-swap-note").textContent = held.saved ? `${km}, saved in your favourites.` : `${km}, not saved. Your changes will be lost.`;
    $("edit-swap-go").textContent = `Edit ${offerName(offer)} instead`;
    dialog.showModal();
  });
  $("edit-swap-go").addEventListener("click", () => {
    dialog.close();
    go();
  });
  $("edit-swap-cancel").addEventListener("click", () => dialog.close());
  // a tap on the dim round the card is Cancel too, as the export dialog's
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
}
