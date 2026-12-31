import { useState } from "preact/hooks";
import { askText } from "../ask";
import { useRemembered } from "../remembered";
import { type CodeLines, describeLines, pasteToAgent, quoteCode } from "../terminal/agent-shell";
import { withForwardSlashes } from "../window/topbar";

export type ReviewComment = CodeLines & { id: string; text: string };

const describeInCheckout = (cwd: string, lines: CodeLines) => {
  const [path, folder] = [withForwardSlashes(lines.path), `${withForwardSlashes(cwd)}/`];
  return describeLines({ ...lines, path: path.startsWith(folder) ? path.slice(folder.length) : path });
};

const writeReview = (comments: ReviewComment[]) =>
  `Review comments on the changes:\n\n${comments.map((comment) => `${quoteCode(comment)}${comment.text}\n`).join("\n")}`;

type ReviewCommentsProps = {
  cwd: string;
  comments: ReviewComment[];
  onChange: (comments: ReviewComment[]) => void;
};

export function ReviewComments({ cwd, comments, onChange }: ReviewCommentsProps) {
  const [problem, setProblem] = useState("");
  const send = (event: MouseEvent) => {
    if (pasteToAgent(event.currentTarget as Element, writeReview(comments))) {
      onChange([]);
    } else {
      setProblem("Show a shell with an agent running in it, then send.");
    }
  };
  return (
    <section class="review-comments" aria-label="Review comments">
      <ul>
        {comments.map((comment) => (
          <li key={comment.id}>
            <span>{describeInCheckout(cwd, comment)}</span>
            <p>{comment.text}</p>
            <button
              aria-label={`Remove ${comment.text}`}
              title="Remove"
              onClick={() => onChange(comments.filter(({ id }) => id !== comment.id))}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <footer>
        {problem && <span role="alert">{problem}</span>}
        <button title="Pastes them in the agent's prompt; Enter there sends it" onClick={send}>
          Send {comments.length} to the agent
        </button>
      </footer>
    </section>
  );
}

export type Review = ReturnType<typeof useReview>;

export function useReview(cwd: string) {
  const [comments, setComments] = useRemembered<ReviewComment[]>(`review-comments:${cwd}`, []);
  const comment = async (lines: CodeLines) => {
    const text = (await askText(`Comment on ${describeInCheckout(cwd, lines)}`, "", "Add"))?.trim();
    if (text) {
      setComments((all) => [...all, { ...lines, text, id: crypto.randomUUID() }]);
    }
  };
  const list = comments.length > 0 && <ReviewComments cwd={cwd} comments={comments} onChange={setComments} />;
  return { comment, list };
}
