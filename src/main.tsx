import { render } from "preact";
import { App } from "./app";
import { isMac, Keymap } from "./keymap";
import { showFieldMenu } from "./menu";
import { serverConnection } from "./web-tauri";

// No WebView menu (Back, Refresh, Print…); our own menus open from their elements' onContextMenu.
addEventListener("contextmenu", (event) => {
  event.preventDefault();
  const field = (event.target as Element).closest<HTMLInputElement | HTMLTextAreaElement>(
    "input:not([type=checkbox], [type=radio]), textarea",
  );
  if (field) {
    showFieldMenu(event, field);
  }
});
// A Mac fires it on the press, and the release would light-dismiss the menu it opens: it waits for the release there.
addEventListener(
  "contextmenu",
  (event) => {
    if (!isMac || !event.buttons) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const { target, type, clientX, clientY } = event;
    const openOnRelease = () =>
      setTimeout(() =>
        target!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY })),
      );
    addEventListener("pointerup", openOnRelease, { once: true });
  },
  true,
);
addEventListener("keydown", (event) => Keymap.press(event), true);

/* The wheel scrolls half of WebView2's distance, smoothly, toward a target that keeps growing while the scroll runs.
   Terminals keep xterm's own scrolling. */
const wheelTargets = new WeakMap<Element, number>();
addEventListener(
  "wheel",
  (event) => {
    if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      return;
    }
    for (let element = event.target as Element | null; element; element = element.parentElement) {
      if (element.classList.contains("xterm")) {
        return;
      }
      if (element.scrollHeight <= element.clientHeight || !/auto|scroll/.test(getComputedStyle(element).overflowY)) {
        continue;
      }
      event.preventDefault();
      const bottom = element.scrollHeight - element.clientHeight;
      const top = Math.min(Math.max((wheelTargets.get(element) ?? element.scrollTop) + event.deltaY / 2, 0), bottom);
      wheelTargets.set(element, top);
      element.addEventListener("scrollend", () => wheelTargets.delete(element), { once: true });
      element.scrollTo({ top, behavior: "smooth" });
      return;
    }
  },
  { passive: false },
);
await serverConnection;
render(<App />, document.getElementById("app")!);
