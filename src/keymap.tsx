/* The IDE's keys (.plans/done/keymap.md): one capture listener on the window (main.tsx), before CodeMirror's and xterm's
   own. A bound key stops there; every other key goes on to the focused component, so a shell gets all the keys the IDE
   doesn't take. Stays in the components: xterm's Ctrl+C, CodeMirror's editing keys, the search bar's and the caret
   box's keys while they're open. */
import { useEffect, useRef, useState } from "preact/hooks";

/** Where a binding applies: the focused pane, the utility pane's shells and Context or the editing pane (the rest). */
type Where = "anywhere" | "editing" | "utility";
/** `keys`: modifiers (Ctrl, Alt, Shift, Meta, in that order) + the key's position (`KeyboardEvent.code`, so any
    keyboard layout works): "Alt+ArrowLeft", "Ctrl+KeyO"; a modifier pressed twice (300 ms apart at most, nothing
    between, as IntelliJ's Search Everywhere) as "Shift Shift". Ctrl is ⌘ on a Mac (`commandKey`); `mac`: its own keys
    there, for one whose Ctrl+ form doesn't suit it. */
type Binding = { keys: string; mac?: string; where: Where; name: string; action: () => void };

/** A Mac: ⌘ does what Ctrl does elsewhere, and Ctrl goes to the shell, as a Mac terminal's. */
export const mac = navigator.userAgent.includes("Mac");
/** The command key is held: Ctrl, ⌘ on a Mac. */
export const commandKey = (event: { ctrlKey: boolean; metaKey: boolean }) => (mac ? event.metaKey : event.ctrlKey);

const modifierNames: Record<string, string> = { Control: "Ctrl", Alt: "Alt", Shift: "Shift" };
const macSymbols: Record<string, string> = { Ctrl: "⌘", Alt: "⌥", Shift: "⇧", Meta: "⌃" };

/** `keys` as the platform writes them: a Mac's modifier symbols, else as they are. */
export const platformKeys = (keys: string) =>
  mac ? keys.replace(/Ctrl|Alt|Shift|Meta/g, (name) => macSymbols[name]!).replaceAll("+", "") : keys;

export class Keymap {
  static bindings: Binding[] = [];
  static lastPress = { keys: "", at: Number.NEGATIVE_INFINITY };

  static bind(given: Binding) {
    const binding = mac && given.mac ? { ...given, keys: given.mac } : given;
    Keymap.bindings.push(binding);
    return () => {
      Keymap.bindings = Keymap.bindings.filter((other) => other !== binding);
    };
  }

  /** The bindings of the focused pane. */
  static applying() {
    const where = document.activeElement?.closest(".utility") ? "utility" : "editing";
    return Keymap.bindings.filter((binding) => binding.where === "anywhere" || binding.where === where);
  }

  static press(event: KeyboardEvent) {
    const modifier = modifierNames[event.key];
    const modifiers = [
      commandKey(event) && "Ctrl",
      event.altKey && "Alt",
      event.shiftKey && "Shift",
      (mac ? event.ctrlKey : event.metaKey) && "Meta",
    ];
    const keys = modifier ?? [...modifiers, event.code].filter(Boolean).join("+");
    const double =
      modifier && !event.repeat && keys === Keymap.lastPress.keys && event.timeStamp - Keymap.lastPress.at < 300;
    Keymap.lastPress = { keys: double || event.repeat ? "" : keys, at: event.timeStamp };
    const binding = Keymap.applying().find((b) => b.keys === (double ? `${keys} ${keys}` : keys));
    if (!binding) return;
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

/* F1: the focused pane's keys, from the registry, so the list can't drift from what the keys do. */
export function KeymapHelp() {
  const popover = useRef<HTMLDivElement>(null);
  const [listed, setListed] = useState<Binding[]>([]);
  useBinding(true, {
    keys: "F1",
    where: "anywhere",
    name: "Keys",
    action: () => {
      setListed(Keymap.applying());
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
