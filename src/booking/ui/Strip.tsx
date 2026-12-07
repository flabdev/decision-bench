import { Marker } from "../../ui/ResultsScreen";
import type { MatchView } from "../view";
import { standings } from "./Side";
import type { Series } from "./series";

// The live leaderboard across the top, as in Tetris: one slot per model in
// points order, sliding to its new place when the order changes.

interface Props {
  view: MatchView;
  series: Map<string, Series>;
  hover: string | null;
  onHover: (id: string | null) => void;
}

export function Strip({ view, series, hover, onHover }: Props) {
  const order = standings(view);
  const place = new Map(order.map((a, i) => [a.id, i]));
  const n = view.agents.length;
  // Up to eight slots in a row; more models wrap onto a second row, in rank order.
  const perRow = n > 8 ? Math.ceil(n / 2) : n;
  const rows = Math.ceil(n / perRow);
  return (
    <ol
      className="score-strip bk-strip"
      data-dense={n > 8 || undefined}
      aria-label="Live standings"
      style={{ ["--slots" as string]: perRow, ["--strip-rows" as string]: rows }}
    >
      {view.agents.map((a) => {
        const rank = place.get(a.id) ?? 0;
        const s = series.get(a.id)!;
        const booked = a.results.filter((r) => r.outcome === "booked").length;
        return (
          <li
            key={a.id}
            className="score-slot"
            data-leader={rank === 0 && a.points > 0 ? "true" : undefined}
            data-out={a.out ? "true" : undefined}
            data-hl={hover === a.id || undefined}
            style={{ transform: `translate(${(rank % perRow) * 100}%, ${Math.floor(rank / perRow) * 100}%)` }}
            onMouseEnter={() => onHover(a.id)}
            onMouseLeave={() => onHover(null)}
          >
            <span className="score-rank">{rank + 1}</span>
            <span className="score-body">
              <span className="score-name">
                <Marker shape={s.shape} color={s.color} /> {a.name}
              </span>
              <span className="score-metric">{a.points} pts</span>
              <span className="score-sub">
                {booked}/{a.results.length} booked · {a.out ? "out" : "♥".repeat(a.lives)}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
