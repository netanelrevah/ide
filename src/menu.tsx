/* The right-click menus: a place's `onContextMenu` calls `showMenu` with the actions it has. */
import { render } from "preact";
import { copyText } from "./clipboard";
import { reveal_path } from "./ipc/projects";
import { platformKeys } from "./keymap";
import { hostOs, inBrowserTab } from "./web-tauri";

export type MenuItem = { label: string; keys?: string; danger?: boolean; action: () => unknown };
/* "-" is a line; false and undefined are items the place doesn't have now. */
export type MenuItems = (MenuItem | "-" | false | undefined)[];

/* Rust shows a folder on its own desktop: a tab's is the server's, and on Linux it does nothing. */
export const onDesktop = () => !inBrowserTab && hostOs !== "linux";
export const folderLabel = () => (hostOs === "macos" ? "Show in Finder" : "Show in Explorer");
export const nativePath = (path: string) => (hostOs === "windows" ? path.replaceAll("/", "\\") : path);

export const copyItem = (label: string, text: string): MenuItem => ({ label, action: () => copyText(text) });
export const pathItems = (path: string): MenuItems => [
  copyItem("Copy path", nativePath(path)),
  onDesktop() && { label: folderLabel(), action: () => reveal_path(nativePath(path)) },
];

/* Opens a menu at the pointer, moved as little as keeps it inside the window; an open one that grew stays where it is. */
export function placeMenu(menu: HTMLElement, x = menu.offsetLeft, y = menu.offsetTop) {
  if (!menu.matches(":popover-open")) {
    menu.showPopover();
  }
  menu.style.insetInlineStart = `${Math.max(0, Math.min(x, innerWidth - menu.offsetWidth))}px`;
  menu.style.insetBlockStart = `${Math.max(0, Math.min(y, innerHeight - menu.offsetHeight))}px`;
}

const withoutSpareLines = (items: MenuItems) =>
  items
    .filter((item) => !!item)
    .filter((item, index, all) => item !== "-" || (index > 0 && index < all.length - 1 && all[index + 1] !== "-"));

export const MenuButtons = ({ items, close }: { items: (MenuItem | "-")[]; close: () => void }) => (
  <>
    {items.map((item, index) =>
      item === "-" ? (
        <hr key={index} />
      ) : (
        <button
          key={item.label}
          class={item.danger ? "menu-item danger" : "menu-item"}
          role="menuitem"
          onClick={() => {
            close();
            void item.action();
          }}
        >
          {item.label}
          {item.keys && <kbd>{platformKeys(item.keys)}</kbd>}
        </button>
      ),
    )}
  </>
);

/* From a button's click (⋮), it's under the button. The element it's for has the class `menu-open` while it shows. */
export async function showMenu(event: MouseEvent, label: string, items: MenuItems | Promise<MenuItems>) {
  event.preventDefault();
  event.stopPropagation();
  const owner = event.currentTarget as HTMLElement;
  const shown = withoutSpareLines(await items);
  if (shown.length === 0) {
    return;
  }
  owner.classList?.add("menu-open"); // the window, a text field's, has none
  // Outside the popover or dialog it was opened in, it would close the one and be inert over the other.
  const container = (event.target as Element).closest("dialog, [popover]") ?? document.body;
  const menu = container.appendChild(document.createElement("div"));
  menu.className = "menu";
  menu.popover = "auto";
  menu.role = "menu";
  menu.ariaLabel = label;
  // The focus stays where it was: Cut and Paste act there.
  menu.addEventListener("mousedown", (press) => press.preventDefault());
  menu.addEventListener("toggle", (toggle) => {
    if ((toggle as ToggleEvent).newState !== "closed") {
      return;
    }
    owner.classList?.remove("menu-open");
    render(null, menu);
    menu.remove();
  });
  render(<MenuButtons items={shown} close={() => menu.hidePopover()} />, menu);
  const under = event.type === "click" && owner.getBoundingClientRect();
  placeMenu(menu, under ? under.left : event.clientX, under ? under.bottom : event.clientY);
  // The keyboard's menu key, or its press of a button, has no pointer.
  if ((event as PointerEvent).pointerType === "") {
    menu.querySelector("button")!.focus();
  }
}

/* The clipboard's text, undefined when the page may not read it or it holds none. */
export const readClipboard = () =>
  navigator.clipboard?.readText().then(
    (text) => text || undefined,
    () => undefined,
  );

/* A text field's menu. The browser's own commands keep the field's undo and its input events. */
export function showFieldMenu(event: MouseEvent, field: HTMLInputElement | HTMLTextAreaElement) {
  field.focus();
  const selected = field.selectionStart !== field.selectionEnd;
  const editable = !field.readOnly && !field.disabled;
  const paste = async () => {
    const text = await readClipboard();
    if (text) {
      document.execCommand("insertText", false, text);
    }
  };
  showMenu(event, "Text actions", [
    selected && editable && { label: "Cut", keys: "Ctrl+X", action: () => document.execCommand("cut") },
    selected && { label: "Copy", keys: "Ctrl+C", action: () => document.execCommand("copy") },
    editable && { label: "Paste", keys: "Ctrl+V", action: paste },
    !!field.value && { label: "Select all", keys: "Ctrl+A", action: () => field.select() },
  ]);
}
