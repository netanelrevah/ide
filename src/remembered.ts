/* A project's state in localStorage (shared by the windows), so it outlives its window and goes along on a move. */
import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** `restore` fixes up a stored value that no longer holds. Another key (the editor gone to another checkout) reads its
    own value, one render after. */
export function useRemembered<T>(key: string, initial: T, restore = (value: T) => value) {
  const read = () => {
    const stored = localStorage.getItem(key);
    return stored ? restore(JSON.parse(stored)) : initial;
  };
  const [value, setValue] = useState<T>(read);
  const readFrom = useRef(key);
  // Not useEffect: it waits for a paint, and a reload before that would lose the last edit.
  useLayoutEffect(() => {
    if (readFrom.current === key) {
      return localStorage.setItem(key, JSON.stringify(value));
    }
    readFrom.current = key;
    setValue(read());
  }, [key, value]);
  return [value, setValue] as const;
}
