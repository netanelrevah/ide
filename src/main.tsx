import { render } from "preact";
import { App } from "./app";
import { Keymap } from "./keymap";

// No WebView menu (Back, Refresh, Print…); our own menus open from their elements' onContextMenu.
addEventListener("contextmenu", (e) => e.preventDefault());
addEventListener("keydown", (e) => Keymap.press(e), true);

/* The wheel scrolls half of WebView2's distance, smoothly, toward a target that keeps growing while the scroll runs.
   Terminals keep xterm's own scrolling. */
const wheelTargets = new WeakMap<Element, number>();
addEventListener(
  "wheel",
  (e) => {
    if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    for (let element = e.target as Element | null; element; element = element.parentElement) {
      if (element.classList.contains("xterm")) return;
      if (element.scrollHeight <= element.clientHeight || !/auto|scroll/.test(getComputedStyle(element).overflowY))
        continue;
      e.preventDefault();
      const bottom = element.scrollHeight - element.clientHeight;
      const top = Math.min(Math.max((wheelTargets.get(element) ?? element.scrollTop) + e.deltaY / 2, 0), bottom);
      wheelTargets.set(element, top);
      element.addEventListener("scrollend", () => wheelTargets.delete(element), { once: true });
      element.scrollTo({ top, behavior: "smooth" });
      return;
    }
  },
  { passive: false },
);
render(<App />, document.getElementById("app")!);
