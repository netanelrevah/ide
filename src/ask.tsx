/* A Yes / No question in the window's own style: a modal <dialog> (Esc or a press outside says No). */
import { render, type ComponentChildren } from "preact";

export const Question = ({ title, children }: { title: string; children: ComponentChildren }) => (
  <form method="dialog" class="question">
    <h2>{title}</h2>
    <p>{children}</p>
    <footer>
      <button value="no">No</button>
      <button value="yes" class="primary" autofocus>
        Yes
      </button>
    </footer>
  </form>
);

/* An input's Enter says Yes: the form's implicit submit would press its first button, No. */
export function answerYesOnEnter(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
  if (e.key !== "Enter") return;
  e.preventDefault();
  e.currentTarget.form!.querySelector<HTMLButtonElement>(".primary")!.click();
}

/* True on Yes. */
export const ask = (title: string, message: ComponentChildren) =>
  new Promise<boolean>((resolve) => {
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.setAttribute("closedby", "any");
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "yes");
      render(null, dialog);
      dialog.remove();
    });
    render(<Question title={title}>{message}</Question>, dialog);
    dialog.showModal();
  });
