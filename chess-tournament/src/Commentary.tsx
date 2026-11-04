import type { ReactNode } from "react";
import { useTable } from "spacetimedb/react";
import { tables } from "./module_bindings";
import type { Comment, Move, User } from "./module_bindings/types";
import { displayName } from "./game";

/** "1. f3" for white's moves, "2... Qh4#" for black's. */
function moveLabel(move: Move) {
  const number = Math.floor(move.moveIndex / 2) + 1;
  const dots = move.moveIndex % 2 === 0 ? "." : "...";
  return `${number}${dots} ${move.algebraicNotation}`;
}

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
      return "Trivia";
    case "Player":
      return displayName(users, comment.persona.value);
  }
}

type Props = {
  matchId: bigint;
  moves: readonly Move[];
  users: readonly User[];
};

export function Commentary({ matchId, moves, users }: Props) {
  const [comments] = useTable(
    tables.comment.where((r) => r.matchId.eq(matchId)),
  );
  if (comments.length === 0) return null;

  const newestFirst = [...comments].sort((a, b) =>
    Number(b.postedAt.microsSinceUnixEpoch - a.postedAt.microsSinceUnixEpoch),
  );

  return (
    <section className="commentary">
      <h3>Commentary</h3>
      {newestFirst.map((c) => {
        const move = moves.find((m) => m.id === c.moveId);
        return (
          <article key={String(c.id)}>
            <header>
              <strong>{personaLabel(c, users)}</strong>
              {move && <span className="muted"> on {moveLabel(move)}</span>}
            </header>
            <Markdown text={c.text} />
          </article>
        );
      })}
    </section>
  );
}
