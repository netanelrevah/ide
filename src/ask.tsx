/* A Yes / No question in the window's own style: a modal <dialog> (Esc or a press outside says No). */
import { type ComponentChildren, render } from "preact";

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
export function answerYesOnEnter(event: KeyboardEvent & { currentTarget: HTMLInputElement }) {
  if (event.key !== "Enter") {
    return;
  }
  event.preventDefault();
  event.currentTarget.form!.querySelector<HTMLButtonElement>(".primary")!.click();
}

/* `form` in a modal; its answer is `read` from the closed dialog, whose returnValue is the button pressed. */
const showQuestion = <Answer,>(form: ComponentChildren, read: (dialog: HTMLDialogElement) => Answer) =>
  new Promise<Answer>((resolve) => {
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.setAttribute("closedby", "any");
    dialog.addEventListener("close", () => {
      resolve(read(dialog));
      render(null, dialog);
      dialog.remove();
    });
    render(form, dialog);
    dialog.showModal();
  });

export const ask = (title: string, message: ComponentChildren) =>
  showQuestion(<Question title={title}>{message}</Question>, (dialog) => dialog.returnValue === "yes");

/* A typed answer, as prompt() takes one, null on Cancel; `action` names its button. Unlike prompt()'s, that is a click:
   a tab it opens isn't a blocked pop-up (a browser allows one only for a few seconds after a click, and typing outlasts
   them). */
export const askText = (title: string, value = "", action = "Open") =>
  showQuestion(
    <form method="dialog" class="question">
      <h2>{title}</h2>
      <input type="text" aria-label={title} value={value} autofocus onKeyDown={answerYesOnEnter} />
      <footer>
        <button value="no">Cancel</button>
        <button value="yes" class="primary">
          {action}
        </button>
      </footer>
    </form>,
    (dialog) => (dialog.returnValue === "yes" ? dialog.querySelector("input")!.value : null),
  );
