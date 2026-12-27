import { render } from "preact";
import { App } from "./app";
import { Keymap, mac } from "./keymap";
import { showFieldMenu } from "./menu";
import { connected } from "./web-tauri";

// No WebView menu (Back, Refresh, Print…); our own menus open from their elements' onContextMenu.
addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const field = (e.target as Element).closest<HTMLInputElement | HTMLTextAreaElement>(
    "input:not([type=checkbox], [type=radio]), textarea",
  );
  if (field) showFieldMenu(e, field);
});
// A Mac fires it on the press, and the release would light-dismiss the menu it opens: it waits for the release there.
addEventListener(
  "contextmenu",
  (e) => {
    if (!mac || !e.buttons) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const released = { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY };
    addEventListener("pointerup", () => setTimeout(() => e.target!.dispatchEvent(new MouseEvent(e.type, released))), {
      once: true,
    });
  },
  true,
);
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
await connected;
render(<App />, document.getElementById("app")!);
