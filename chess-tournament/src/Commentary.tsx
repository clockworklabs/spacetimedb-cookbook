import { useState, type ReactNode } from "react";
import { useTable } from "spacetimedb/react";
import { tables } from "./module_bindings";
import type { Comment, Move, User } from "./module_bindings/types";
import { displayName, moveLabel } from "./game";
import { useCommentaryVoice } from "./speech";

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

/** The story of the game, newest line first. */
export function Commentary({ matchId, moves, users }: Props) {
  const [comments] = useTable(
    tables.comment.where((r) => r.matchId.eq(matchId)),
  );
  // Off until clicked: browsers only allow speech after a user gesture.
  const [soundOn, setSoundOn] = useState(false);
  useCommentaryVoice(matchId, soundOn);

  if (comments.length === 0) return null;

  const newestFirst = [...comments].sort((a, b) =>
    Number(b.postedAt.microsSinceUnixEpoch - a.postedAt.microsSinceUnixEpoch),
  );

  return (
    <section className="commentary">
      <header className="commentary-header">
        <h3>Commentary</h3>
        <button
          className="secondary"
          aria-pressed={soundOn}
          onClick={() => setSoundOn((on) => !on)}
        >
          {soundOn ? "Sound off" : "Sound on"}
        </button>
      </header>
      {newestFirst.map((c) => {
        const move = moves.find((m) => m.id === c.moveId);
        return (
          <article key={String(c.id)} className={c.persona.tag.toLowerCase()}>
            <header>
              <strong>{personaLabel(c, users)} </strong>
              {move && <span className="muted">on {moveLabel(move)}</span>}
            </header>
            <Markdown text={c.text} />
          </article>
        );
      })}
    </section>
  );
}
