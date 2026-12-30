/**
 * Text colours for every Recharts chart (USMCPO-117 E).
 *
 * Recharts colours chart TEXT with the SERIES colour: each tooltip row gets
 * `color: entry.color`, a legend label gets the series colour, and a pie label
 * gets its slice's fill. Series colours are picked for lines and bars (3:1),
 * not for text, and fail 4.5:1 on our grounds. These helpers put the app's own
 * text colours back. The series colours stay on the marks themselves.
 *
 * Pure: React types only, no fetching, no hooks, no recharts import (the
 * dashboard widgets may import it, see widgets-do-not-fetch.arch.test.ts).
 * `chart-text.arch.test.ts` checks that every chart uses these.
 */
import type { CSSProperties, ReactNode, SVGProps } from "react";

/**
 * Props for Recharts' built-in `<Tooltip>`: spread as `{...CHART_TOOLTIP}`.
 * Keeping the built-in content keeps its sorting, formatters, units, null-row
 * hiding and its `role="status"` live region; only the colours change.
 * `itemStyle` is spread over each row's `color: entry.color`, so rows read in
 * `--text`, not the series colour.
 */
export const CHART_TOOLTIP: {
  contentStyle: CSSProperties;
  labelStyle: CSSProperties;
  itemStyle: CSSProperties;
} = {
  contentStyle: {
    backgroundColor: "var(--overlay)",
    border: "1px solid var(--border)",
    borderRadius: "8px",
    fontSize: "12px",
    color: "var(--text)",
  },
  labelStyle: { color: "var(--text)" },
  itemStyle: { color: "var(--text)" },
};

/**
 * A legend label in `--text`. Recharts colours its own wrapper span with the
 * series colour, so the formatter must return its own coloured element.
 * Recharts calls a legend formatter as `(value, entry, index)`, so never pass
 * this directly: use `formatter={(v) => chartLegendText(v)}`.
 */
export function chartLegendText(value: ReactNode, fontSize?: number) {
  return <span style={{ color: "var(--text)", fontSize }}>{value}</span>;
}

/** What Recharts tells a pie label about its slice. */
export interface PieSlice {
  name?: unknown;
  value?: unknown;
  percent?: number;
  index?: number;
}

interface PieLabelProps extends PieSlice {
  /** The label text for one slice. */
  text: (slice: PieSlice) => ReactNode;
  /** Set by Recharts when it clones the label for each slice. */
  x?: number | string;
  y?: number | string;
  textAnchor?: SVGProps<SVGTextElement>["textAnchor"];
}

/**
 * A pie slice label in `--text`, at Recharts' default position. Pass it as an
 * element, `label={<PieLabel text={(s) => …} />}`: Recharts clones it with each
 * slice's position and data.
 */
export function PieLabel({ text, x, y, textAnchor, name, value, percent, index }: PieLabelProps) {
  return (
    <text
      x={x}
      y={y}
      textAnchor={textAnchor}
      alignmentBaseline="middle"
      fill="var(--text)"
      className="recharts-pie-label-text"
    >
      {text({ name, value, percent, index })}
    </text>
  );
}
