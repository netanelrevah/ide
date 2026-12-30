/* A line dragged to size the element before it. */
export const dragHeight = (setHeight: (height: number) => void) => (down: PointerEvent) => {
  const line = down.currentTarget as HTMLElement;
  const top = line.previousElementSibling!.getBoundingClientRect().top;
  line.setPointerCapture(down.pointerId);
  line.onpointermove = (move) => setHeight(Math.max(0, Math.round(move.clientY - top)));
  line.onpointerup = () => {
    line.onpointermove = null;
  };
};
