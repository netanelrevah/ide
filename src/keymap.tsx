/* The IDE's keys (.plans/done/keymap.md): one capture listener on the window (main.tsx), before CodeMirror's and xterm's
   own. A bound key stops there; every other key goes on to the focused component, so a shell gets all the keys the IDE
   doesn't take. Stays in the components: xterm's Ctrl+C, CodeMirror's editing keys, the search bar's and the caret
   box's keys while they're open. */
import { useEffect, useRef, useState } from "preact/hooks";

/** Where a binding applies: the focused pane, the terminal pane (the shells, the sidebar) or the editing pane (the
    rest). */
type Where = "anywhere" | "editing" | "terminal";
/** `keys`: modifiers (Ctrl, Alt, Shift, Meta, in that order) + the key's position (`KeyboardEvent.code`, so any
    keyboard layout works): "Alt+ArrowLeft", "Ctrl+KeyO"; a modifier pressed twice (300 ms apart at most, nothing
    between, as IntelliJ's Search Everywhere) as "Shift Shift". Ctrl is ⌘ on a Mac (`commandKey`); `mac`: its own keys
    there, for one whose Ctrl+ form doesn't suit it. */
type Binding = { keys: string; mac?: string; where: Where; name: string; action: () => void };

export const isMac = navigator.userAgent.includes("Mac");
export const commandKey = (event: { ctrlKey: boolean; metaKey: boolean }) => (isMac ? event.metaKey : event.ctrlKey);

const modifierNames: Record<string, string> = { Control: "Ctrl", Alt: "Alt", Shift: "Shift" };
const macSymbols: Record<string, string> = { Ctrl: "⌘", Alt: "⌥", Shift: "⇧", Meta: "⌃" };

export const platformKeys = (keys: string) =>
  isMac ? keys.replace(/Ctrl|Alt|Shift|Meta/g, (name) => macSymbols[name]!).replaceAll("+", "") : keys;

export class Keymap {
  static bindings: Binding[] = [];
  static lastPress = { keys: "", at: Number.NEGATIVE_INFINITY };

  static bind(given: Binding) {
    const binding = isMac && given.mac ? { ...given, keys: given.mac } : given;
    Keymap.bindings.push(binding);
    return () => {
      Keymap.bindings = Keymap.bindings.filter((other) => other !== binding);
    };
  }

  static bindingsOfFocusedPane() {
    const where = document.activeElement?.closest(".terminal-pane") ? "terminal" : "editing";
    return Keymap.bindings.filter((binding) => binding.where === "anywhere" || binding.where === where);
  }

  static press(event: KeyboardEvent) {
    const modifier = modifierNames[event.key];
    const modifiers = [
      commandKey(event) && "Ctrl",
      event.altKey && "Alt",
      event.shiftKey && "Shift",
      (isMac ? event.ctrlKey : event.metaKey) && "Meta",
    ];
    const keys = modifier ?? [...modifiers, event.code].filter(Boolean).join("+");
    const double =
      modifier && !event.repeat && keys === Keymap.lastPress.keys && event.timeStamp - Keymap.lastPress.at < 300;
    Keymap.lastPress = { keys: double || event.repeat ? "" : keys, at: event.timeStamp };
    const pressed = double ? `${keys} ${keys}` : keys;
    const binding = Keymap.bindingsOfFocusedPane().find(({ keys: bound }) => bound === pressed);
    if (!binding) {
      return;
    }
    // A modifier's own press goes on: the shell and the editor see it as ever.
    if (!modifier) {
      event.preventDefault();
      event.stopPropagation();
    }
    binding.action();
  }
}

/** Binds while `active` (a hidden project's keys are off), always to the latest `action`. */
export function useBinding(active: boolean, binding: Binding) {
  const latest = useRef(binding.action);
  latest.current = binding.action;
  useEffect(() => (active ? Keymap.bind({ ...binding, action: () => latest.current() }) : undefined), [active]);
}

const keysShown = (keys: string) =>
  platformKeys(
    keys
      .replace(/Key|Digit/g, "")
      .replace("ArrowLeft", "←")
      .replace("ArrowRight", "→"),
  ).replaceAll("+", " ");

export function KeymapHelp() {
  const popover = useRef<HTMLDivElement>(null);
  const [listed, setListed] = useState<Binding[]>([]);
  useBinding(true, {
    keys: "F1",
    where: "anywhere",
    name: "Keys",
    action: () => {
      setListed(Keymap.bindingsOfFocusedPane());
      popover.current!.togglePopover();
    },
  });
  return (
    <div class="menu keymap-help" popover="auto" ref={popover} role="dialog" aria-label="Keys">
      {listed.map((binding) => (
        <div key={binding.keys} class="menu-item">
          {binding.name}
          <kbd>{keysShown(binding.keys)}</kbd>
        </div>
      ))}
    </div>
  );
}
