import { useState } from "react";
import type { Chess, Square } from "chess.js";

const GLYPHS: Record<string, string> = {
  k: "♚",
  q: "♛",
  r: "♜",
  b: "♝",
  n: "♞",
  p: "♟",
};

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"];

type Props = {
  chess: Chess;
  orientation: "w" | "b";
  /** Whether the viewer may move pieces right now. */
  interactive: boolean;
  lastMove?: { from: string; to: string };
  onMove: (from: string, to: string, promotion?: string) => void;
};

export function Board({
  chess,
  orientation,
  interactive,
  lastMove,
  onMove,
}: Props) {
  const [selected, setSelected] = useState<Square | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{
    from: Square;
    to: Square;
  } | null>(null);

  const targets = selected
    ? chess.moves({ square: selected, verbose: true })
    : [];
  const targetSquares = new Set(targets.map((m) => m.to));

  const files = orientation === "w" ? FILES : [...FILES].reverse();
  const ranks = orientation === "w" ? RANKS : [...RANKS].reverse();

  const click = (sq: Square) => {
    if (!interactive) return;
    const piece = chess.get(sq);
    if (selected && targetSquares.has(sq)) {
      const isPromotion = targets.some((m) => m.to === sq && m.promotion);
      if (isPromotion) {
        setPendingPromotion({ from: selected, to: sq });
      } else {
        onMove(selected, sq);
      }
      setSelected(null);
    } else if (piece && piece.color === chess.turn()) {
      setSelected(sq === selected ? null : sq);
    } else {
      setSelected(null);
    }
  };

  return (
    <div className="board-wrap">
      <div className="board">
        {ranks.map((rank, ri) =>
          files.map((file, fi) => {
            const sq = `${file}${rank}` as Square;
            const piece = chess.get(sq);
            const dark = (FILES.indexOf(file) + Number(rank)) % 2 === 1;
            const classes = [
              "square",
              dark ? "dark" : "light",
              sq === selected && "selected",
              (sq === lastMove?.from || sq === lastMove?.to) && "last",
              targetSquares.has(sq) && (piece ? "capture" : "target"),
              interactive && "clickable",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <div key={sq} className={classes} onClick={() => click(sq)}>
                {piece && (
                  <span
                    className={`piece ${piece.color === "w" ? "white" : "black"}`}
                  >
                    {GLYPHS[piece.type]}
                  </span>
                )}
                {fi === 0 && <span className="coord rank">{rank}</span>}
                {ri === 7 && <span className="coord file">{file}</span>}
              </div>
            );
          }),
        )}
      </div>
      {pendingPromotion && (
        <div className="promotion" onClick={() => setPendingPromotion(null)}>
          <div
            className="promotion-choices"
            onClick={(e) => e.stopPropagation()}
          >
            {(["q", "r", "b", "n"] as const).map((p) => (
              <button
                key={p}
                className={`piece ${chess.turn() === "w" ? "white" : "black"}`}
                onClick={() => {
                  onMove(pendingPromotion.from, pendingPromotion.to, p);
                  setPendingPromotion(null);
                }}
              >
                {GLYPHS[p]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
