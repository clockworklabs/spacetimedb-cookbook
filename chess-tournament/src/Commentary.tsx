import type { ReactNode } from "react";
import { useTable } from "spacetimedb/react";
import { tables } from "./module_bindings";
import type { Comment, Move, User } from "./module_bindings/types";
import { displayName, moveLabel } from "./game";

// Models write light markdown: paragraphs, **bold**, *italic*, `code`.
// Render just that, as React elements, so no model output becomes HTML.
const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (/^`.+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    if (/^\*\*.+\*\*$/.test(part))
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (/^([*_]).+\1$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

function Markdown({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n\s*\n/).map((paragraph, i) => (
        <p key={i}>{inline(paragraph.trim())}</p>
      ))}
    </>
  );
}

function personaLabel(comment: Comment, users: readonly User[]) {
  switch (comment.persona.tag) {
    case "Trivia":
      return "Researcher";
    case "Commentator":
      return "Commentator";
    case "Player":
      return displayName(users, comment.persona.value);
  }
}

type Props = {
  matchId: bigint;
  moves: readonly Move[];
  users: readonly User[];
};

type ColumnProps = {
  title: string;
  comments: Comment[];
  moves: readonly Move[];
  users: readonly User[];
  /** Name who said each line; pointless where only one persona speaks. */
  showPersona: boolean;
};

function Column({ title, comments, moves, users, showPersona }: ColumnProps) {
  return (
    <div className="commentary-column">
      <h3>{title}</h3>
      {comments.length === 0 && <p className="muted">Nothing yet.</p>}
      {comments.map((c) => {
        const move = moves.find((m) => m.id === c.moveId);
        return (
          <article key={String(c.id)} className={c.persona.tag.toLowerCase()}>
            <header>
              {showPersona && <strong>{personaLabel(c, users)} </strong>}
              {move && <span className="muted">on {moveLabel(move)}</span>}
            </header>
            <Markdown text={c.text} />
          </article>
        );
      })}
    </div>
  );
}

/** The story of the game on the left, the researcher's notes on the right. */
export function Commentary({ matchId, moves, users }: Props) {
  const [comments] = useTable(
    tables.comment.where((r) => r.matchId.eq(matchId)),
  );
  if (comments.length === 0) return null;

  const newestFirst = [...comments].sort((a, b) =>
    Number(b.postedAt.microsSinceUnixEpoch - a.postedAt.microsSinceUnixEpoch),
  );
  const research = newestFirst.filter((c) => c.persona.tag === "Trivia");
  const commentary = newestFirst.filter((c) => c.persona.tag !== "Trivia");

  return (
    <section className="commentary">
      <Column
        title="Commentary"
        comments={commentary}
        moves={moves}
        users={users}
        showPersona
      />
      <Column
        title="Research"
        comments={research}
        moves={moves}
        users={users}
        showPersona={false}
      />
    </section>
  );
}
