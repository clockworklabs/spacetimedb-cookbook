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

/** The match's comments, newest first. */
function useComments(matchId: bigint) {
  const [comments] = useTable(
    tables.comment.where((r) => r.matchId.eq(matchId)),
  );
  return [...comments].sort((a, b) =>
    Number(b.postedAt.microsSinceUnixEpoch - a.postedAt.microsSinceUnixEpoch),
  );
}

function onMove(c: Comment, moves: readonly Move[]) {
  const move = moves.find((m) => m.id === c.moveId);
  return move ? `on ${moveLabel(move)}` : null;
}

/** The newest line, shown like a broadcast caption. */
export function Caption({ matchId, moves, users }: Props) {
  const [latest] = useComments(matchId);
  if (!latest) return null;
  const onAir = latest.persona.tag === "Commentator";
  return (
    // Keyed by comment, so each new line wipes on afresh.
    <figure
      key={String(latest.id)}
      className={`caption ${latest.persona.tag.toLowerCase()}`}
      aria-live="polite"
    >
      <figcaption className="speaker">
        {onAir && <span className="tally" />}
        {personaLabel(latest, users)}
        <span className="on-move">{onMove(latest, moves)}</span>
      </figcaption>
      <blockquote>
        <Markdown text={latest.text} />
      </blockquote>
    </figure>
  );
}

/** Everything said before the newest line. */
export function Transcript({ matchId, moves, users }: Props) {
  const [, ...earlier] = useComments(matchId);
  if (earlier.length === 0) return null;
  return (
    <section className="transcript">
      <h3>Earlier</h3>
      {earlier.map((c) => (
        <article key={String(c.id)} className={c.persona.tag.toLowerCase()}>
          <header>
            <strong>{personaLabel(c, users)}</strong>
            <span className="muted">{onMove(c, moves)}</span>
          </header>
          <Markdown text={c.text} />
        </article>
      ))}
    </section>
  );
}
