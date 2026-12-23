// Loop's preferences (ROADMAP section 15, UI.md "Preferences"): less or more
// climb, less or more soft ground, for the next search. Hidden at first,
// behind the Preferences pill on the panel's top edge, as the panel is what
// most people see first and Any suits them. With both on Any, a search is
// exactly as it was before there were any: nothing is sent.
//
// Not kept: opening the app starts on Any, so nothing set long ago changes
// what comes back (the user, 2026-12-23). They stay from search to search.
//
// Element ids: #prefs-tab (the pill), #prefs (the drawer, with a button for
// each choice: data-pref and data-value), #prefs-note.

import { createSmoother } from "./panel.js";
import { $ } from "./ui.js";

const WORDS = { climb: "climb", soft: "soft ground" };

export function createPrefs() {
  const body = document.body;
  const prefs = { climb: "any", soft: "any" };
  const tab = $("prefs-tab"), drawer = $("prefs"), note = $("prefs-note");
  const PHONE = matchMedia("(max-width: 899px)");
  // the panel's gaps: 10px on phones, 14px on laptops (css .setup)
  const smooth = { phone: createSmoother(10), laptop: createSmoother(14) };
  let isOpen = false; // or on its way to being

  // What's set, in words: "More climb · less soft ground", "" for nothing.
  function words() {
    const set = Object.keys(prefs).filter((k) => prefs[k] !== "any").map((k) => `${prefs[k]} ${WORDS[k]}`).join(" · ");
    return set.charAt(0).toUpperCase() + set.slice(1);
  }

  function sync() {
    if (!tab || !drawer) return;
    const set = words();
    // shut, the pill says what's set; open, the choices do
    tab.textContent = isOpen || !set ? "Preferences" : set;
    tab.classList.toggle("on", !!set);
    tab.setAttribute("aria-label", set ? `Preferences: ${set}` : "Preferences");
    tab.setAttribute("aria-expanded", isOpen);
    for (const b of drawer.querySelectorAll("[data-pref]")) {
      const on = prefs[b.dataset.pref] === b.dataset.value;
      b.setAttribute("aria-checked", on);
      b.tabIndex = on ? 0 : -1; // Tab goes to the choice, arrows between them
    }
    if (note) note.textContent = set ? "Routes can be any shape, like out to a park, a lap of it, and back." : "On Any you get the usual loops. Less and More lean the search your way.";
  }

  function setOpen(open, glide = true) {
    if (!drawer || isOpen === open) return;
    const apply = () => body.classList.toggle("prefs-open", open);
    isOpen = open;
    sync();
    if (glide) smooth[PHONE.matches ? "phone" : "laptop"]([drawer], open, apply);
    else apply();
  }

  function choose(b) {
    prefs[b.dataset.pref] = b.dataset.value;
    sync();
  }

  tab?.addEventListener("click", () => setOpen(!isOpen));
  drawer?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-pref]");
    if (b) choose(b);
  });
  drawer?.addEventListener("keydown", (e) => {
    const b = e.target.closest("[data-pref]"), by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!b || !by) return;
    e.preventDefault();
    e.stopPropagation(); // the arrow keys step through routes elsewhere
    const all = [...b.parentElement.children], next = all[(all.indexOf(b) + by + all.length) % all.length];
    choose(next);
    next.focus();
  });
  sync();

  return {
    // what to send with a search: only what's set
    params: () => Object.fromEntries(Object.entries(prefs).filter(([, v]) => v !== "any")),
    // shut for the next time the panel shows (routes found)
    close: () => setOpen(false, false),
  };
}
