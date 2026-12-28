/* The clipboard's own API refuses a page without the focus and is missing on a server's plain http address; the copy
   command takes both, inside a click or a key. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    if (!runCopyCommand(text)) {
      throw error;
    }
  }
}

function runCopyCommand(text: string) {
  const fill = (event: ClipboardEvent) => {
    event.clipboardData!.setData("text/plain", text);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("copy", fill, { capture: true });
  try {
    return document.execCommand("copy");
  } finally {
    window.removeEventListener("copy", fill, { capture: true });
  }
}
