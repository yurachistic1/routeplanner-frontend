// The bottom panel's moving parts, shared by the modes that use them (GPS
// art and A to B; moved out of art.js on 2026-11-20).
//
// createSmoother(): parts of the panel that appear or fold away grow and
// shrink in place (height, the grid gap beside them, and fading), so the
// panel's top edge glides and the main button stays put at the bottom.
//
// attachGrip(): the grip on GPS art's panel (phones, UI.md "Grip") folds
// the panel to its first row and opens it again.
//
// createPanelSwipe(): on phones, a swipe down puts the whole panel away, in
// every mode, and a swipe up on the pill it leaves brings it back (UI.md
// "Putting the panel away", 2026-12-27, the user's sister).

import { $ } from "./ui.js";

const EASE = "cubic-bezier(.2, .8, .2, 1)", DUR = 280;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Returns smooth(els, show, apply). show: apply() makes els visible first,
// then they grow; hide: they shrink, then apply() hides them. gap is the
// grid gap (px) each one takes with it. Nothing moves with reduced motion.
// smooth() returns a promise that settles when the panel has stopped
// moving (rejected if another smooth() cut it short).
export function createSmoother(gap = 10) {
  let folding = []; // animations still running
  return function smooth(els, show, apply) {
    for (const a of folding) a.cancel();
    folding = [];
    if (calm()) return Promise.resolve(apply());
    if (show) apply();
    const anims = els.filter((el) => el.offsetHeight > 0).map((el) => {
      const side = el.previousElementSibling ? "marginTop" : "marginBottom";
      // padding and borders close too, or they'd be left to jump at the end
      const cs = getComputedStyle(el);
      const open = {
        height: `${el.offsetHeight}px`, [side]: "0px", opacity: 1,
        paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, borderTopWidth: cs.borderTopWidth, borderBottomWidth: cs.borderBottomWidth,
      };
      const shut = {
        height: "0px", [side]: `-${gap}px`, opacity: 0,
        paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px", borderBottomWidth: "0px",
      };
      el.style.overflow = "hidden";
      const a = el.animate(show ? [shut, open] : [open, shut], { duration: DUR, easing: EASE, fill: "forwards" });
      a.finished.then(() => { el.style.overflow = ""; }, () => { el.style.overflow = ""; });
      return a;
    });
    folding = anims;
    const done = Promise.all(anims.map((a) => a.finished)).then(() => {
      if (!show) apply();
      anims.forEach((a) => a.cancel());
    });
    done.catch(() => {}); // cut short: nobody needs telling
    return done;
  };
}

// grip: the .deck-grip button. canFold() says whether there's anything to
// fold now, isFolded() whether it is; setFolded(on) folds or opens it (and
// keeps the grip's aria-expanded and label right). A tap does it, or puts
// the panel away where there's nothing to fold; so does dragging it with a
// mouse. A finger's swipes, on the grip or anywhere else on the panel, are
// createPanelSwipe's, which folds first and then puts away.
let fold = null, swipe = null;
export function attachGrip(grip, { canFold, isFolded, setFolded }) {
  fold = { canFold, isFolded, setFolded };
  const step = (down) => {
    if (!down) setFolded(false);
    else if (canFold() && !isFolded()) setFolded(true);
    else swipe?.hide();
  };
  let dragY = null, dragged = false;
  grip.addEventListener("pointerdown", (e) => {
    dragged = false;
    if (e.pointerType !== "mouse") return;
    dragY = e.clientY;
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener("pointermove", (e) => {
    if (dragY === null) return;
    const dy = e.clientY - dragY;
    if (Math.abs(dy) < 24) return;
    dragged = true;
    dragY = null;
    step(dy > 0);
  });
  grip.addEventListener("pointerup", () => { dragY = null; });
  grip.addEventListener("pointercancel", () => { dragY = null; });
  grip.addEventListener("click", () => {
    if (dragged) { dragged = false; return; }
    step(!isFolded());
  });
}

// ----- putting the panel away (phones) -----
// The panel follows the finger down behind the shelf, with the buttons
// above it (they're its children). Let go still moving, it goes that way;
// let go once stopped, it goes if it's a third of the way there. Then it's
// body.panel-away, and CSS leaves the buttons and the pill #panel-pull just
// above the shelf. The panel's box is really that small then, so everything
// measured from it (framing a route, the room a dragged point has, which
// buttons fit) uses the map that came free. Whoever measures it needs
// telling once it has stopped sliding: "panelsettled" on the panel. What's
// in the panel stays as it was, and it comes back by itself when there's
// something else in it (another mode, routes found, a new search), not when
// a point is placed: that's what the room is for.
//
// Touch events, not pointer ones: where the panel scrolls inside (a phone on
// its side), only they can take a swipe down at its top from the browser.
const SLOP = 8;      // px before a touch counts as a swipe
const MOVING = 0.15; // px/ms: still going this fast when let go, it goes that way
const FAR = 0.3;     // of the way, let go once stopped
// Above the panel rather than in it: they stay when it's away.
const FLOATING = ".locate-btn, .edit-pill, .p2p-history, .panel-pull";
// Cards that open over the panel, and scroll.
const CARDS = ".help-card, .settings-menu";
// The elevation chart is read with a finger along it, from the moment it's
// touched. Only a quick swipe straight down there is the panel's: not once
// the finger has rested on it this long (ms), nor going more than half as
// far sideways as down.
const CHART = ".profile-chart", RESTED = 250;

// Brings the panel back if it's away; says whether it was (the shelf's
// button for the mode you're in does only that then, js/modes.js).
export function showPanel() {
  if (!swipe?.isAway()) return false;
  swipe.show();
  return true;
}

export function createPanelSwipe() {
  const body = document.body, deck = document.querySelector(".deck");
  const grip = $("panel-grip"), pull = $("panel-pull");
  const PHONE = matchMedia("(max-width: 899px)");
  const isAway = () => body.classList.contains("panel-away");
  let at = 0;      // how far down the panel is drawn, px
  let far = 0;     // how far down it goes
  let end = null;  // ends the slide under way at once
  let t = null;    // the touch: where it started, and what it's doing once it's a swipe

  function place(y) {
    at = y;
    deck.style.transform = y ? `translateY(${y}px)` : "";
  }
  // From where the panel stands to where it's away, by the buttons above
  // it, so they land exactly where they'll be.
  function measure() {
    const was = isAway(), line = () => $("focus").getBoundingClientRect().bottom;
    body.classList.add("panel-moving"); // no gliding of its own (css), or it's measured half way
    deck.style.transform = "";
    body.classList.remove("panel-away");
    const up = line();
    body.classList.add("panel-away");
    const down = line();
    body.classList.toggle("panel-away", was);
    place(at);
    return Math.max(0, down - up);
  }
  // Slides from where it is to away or back, then leaves it so.
  function settle(away) {
    const how = { duration: DUR, easing: EASE, fill: "forwards" };
    const to = `translateY(${away ? far : 0}px)`, from = `translateY(${at}px)`;
    const anims = [];
    end = () => {
      end = null;
      body.classList.toggle("panel-away", away);
      place(0);
      for (const a of anims) a.cancel();
      deck.dispatchEvent(new Event("panelsettled"));
      requestAnimationFrame(() => { if (!end && !t?.doing) body.classList.remove("panel-moving"); });
    };
    if (calm()) return end();
    if (away) {
      // the last of it, still above the shelf, fades as it gets there
      anims.push(deck.animate([{ transform: from }, { transform: to, backgroundColor: "transparent", borderColor: "transparent" }], how));
      for (const el of deck.querySelectorAll(":scope > *, .p2p > *")) {
        if (el.matches(`.p2p, ${FLOATING}`) || !el.offsetHeight) continue;
        anims.push(el.animate([{ opacity: 1 }, { opacity: 0 }], how));
      }
    } else anims.push(deck.animate([{ transform: from }, { transform: to }], how));
    const mine = end;
    anims[0].finished.then(() => { if (end === mine) mine(); }, () => {});
  }
  const shown = () => PHONE.matches && deck.getClientRects().length > 0;
  function hide() {
    end?.();
    if (isAway() || !shown()) return;
    far = measure();
    const key = grip === document.activeElement;
    if (!key && deck.contains(document.activeElement)) document.activeElement.blur(); // the keyboard goes too
    settle(true);
    if (key) { end?.(); pull.focus({ preventScroll: true }); }
  }
  function show() {
    end?.();
    if (!isAway()) return;
    if (!shown()) return body.classList.remove("panel-away");
    const key = pull === document.activeElement;
    far = measure();
    lift();
    settle(false);
    if (key) [grip, ...deck.querySelectorAll(".info-tab, .deck-grip")].find((b) => b.offsetHeight)?.focus({ preventScroll: true });
  }
  // The panel there again, still down where it was away.
  function lift() {
    body.classList.remove("panel-away");
    place(far);
  }

  // What a swipe that way does, starting on el; null: nothing of ours.
  function meant(el, down) {
    if (isAway()) return down ? null : "open";
    if (!down) return fold?.isFolded() ? "unfold" : null;
    for (let p = el; p && p !== deck.parentElement; p = p.parentElement) if (p.scrollTop > 0) return null; // it scrolls back up first
    return "close";
  }
  const find = (e) => t && [...e.changedTouches].find((p) => p.identifier === t.id);
  deck.addEventListener("touchstart", (e) => {
    if (t || e.touches.length > 1 || !PHONE.matches) return;
    if (!e.target.closest(".panel-pull") && e.target.closest(`${FLOATING}, ${CARDS}`)) return;
    end?.(); // caught as it slid: it's where it was going, and can be swiped from there
    const p = e.touches[0];
    t = { id: p.identifier, x: p.clientX, y: p.clientY, time: e.timeStamp, el: e.target, chart: e.target.closest(CHART), doing: null, trail: [] };
  }, { passive: true });
  // which pointer the finger on the chart is, to take it from the chart
  let chartPointer = null;
  deck.addEventListener("pointerdown", (e) => { chartPointer = e.pointerId; }, true);
  deck.addEventListener("touchmove", (e) => {
    const p = find(e);
    if (!p) return;
    if (!t.doing) {
      const dx = p.clientX - t.x, dy = p.clientY - t.y, moved = Math.max(Math.abs(dx), Math.abs(dy)) >= SLOP;
      const reading = t.chart && (e.timeStamp - t.time > RESTED || Math.abs(dy) < 2 * Math.abs(dx));
      const doing = Math.abs(dy) > Math.abs(dx) && !reading ? meant(t.el, dy > 0) : null;
      if (!doing) { if (moved) t = null; return; } // sideways (GPS art's shapes), or nothing to do
      // the browser decides on the first move whether it scrolls the panel
      if (e.cancelable && (moved || deck.scrollHeight > deck.clientHeight)) e.preventDefault();
      if (!moved) return;
      if (doing === "unfold") { t = null; fold.setFolded(false); return; }
      if (t.chart) {
        try { t.chart.releasePointerCapture(chartPointer); } catch {} // gone already
        t.chart.dispatchEvent(new PointerEvent("pointercancel", { pointerId: chartPointer ?? 0 })); // its reading goes
      }
      t.doing = doing;
      t.from = p.clientY;
      far = measure();
      if (doing === "open") lift();
      t.at = at;
    }
    if (e.cancelable) e.preventDefault();
    t.trail.push({ y: p.clientY, time: e.timeStamp });
    while (t.trail.length > 2 && e.timeStamp - t.trail[0].time > 100) t.trail.shift();
    place(Math.min(far, Math.max(0, t.at + p.clientY - t.from)));
  }, { passive: false });
  function release(e) {
    if (!find(e)) return;
    const { doing, trail } = t;
    t = null;
    if (!doing) return;
    const a = trail[0], b = trail.at(-1);
    // held still before letting go, it isn't moving
    const speed = e.type === "touchend" && e.timeStamp - b.time < 100 && b.time > a.time ? (b.y - a.y) / (b.time - a.time) : 0;
    const opening = doing === "open";
    let away = Math.abs(speed) > MOVING ? speed > 0 : opening ? at > far * (1 - FAR) : at > far * FAR;
    if (e.type === "touchcancel") away = opening;
    // GPS art folds to its first row before it goes, unless pulled well past that
    if (!opening && away && fold?.canFold() && !fold.isFolded() && at < far * 0.7) {
      fold.setFolded(true);
      away = false;
    }
    if (away && deck.contains(document.activeElement)) document.activeElement.blur();
    settle(away);
  }
  deck.addEventListener("touchend", release);
  deck.addEventListener("touchcancel", release);

  grip.addEventListener("click", hide);
  pull.addEventListener("click", show);
  PHONE.addEventListener("change", () => { end?.(); t = null; place(0); body.classList.remove("panel-away", "panel-moving"); });

  // Something else in the panel: back it comes.
  const view = () => [body.dataset.mode, ...["show-results", "art-results", "edit-empty"].map((c) => body.classList.contains(c))].join();
  let last = view();
  new MutationObserver(() => {
    const now = view();
    if (now === last) return;
    last = now;
    if (t?.doing) { t = null; far = at; settle(false); } else show();
  }).observe(body, { attributes: true, attributeFilter: ["class", "data-mode"] });

  swipe = { isAway, hide, show };
}
