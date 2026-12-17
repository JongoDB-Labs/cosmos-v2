"use client";

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from "@/components/charts/lazy-recharts";

interface BurndownChartProps {
  data: Array<{ date: string; ideal: number; actual: number }>;
  /** Shared value-axis maximum (By team). Unset: recharts picks the domain, as before. */
  max?: number;
  /** `false` turns the line animation off. Unset: recharts' default. */
  animate?: boolean;
}

export function BurndownChart({ data, max, animate }: BurndownChartProps) {
  // Only passed when set, so every existing caller renders exactly as before.
  const domain = max !== undefined ? { domain: [0, max] as [number, number] } : {};
  const animation = animate === false ? { isAnimationActive: false } : {};
  if (data.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
        No active sprint data
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -20 }}>
        <XAxis
          dataKey="date"
          tick={{ fontSize: 10, fill: "var(--text-muted)" }}
          axisLine={false}
          tickLine={false}
        />
        <YAxis
          tick={{ fontSize: 11, fill: "var(--text-muted)" }}
          axisLine={false}
          tickLine={false}
          allowDecimals={false}
          {...domain}
        />
        <Tooltip
          contentStyle={{
            backgroundColor: "var(--overlay)",
            border: "1px solid var(--border)",
            borderRadius: "8px",
            fontSize: "12px",
          }}
        />
        <ReferenceLine y={0} stroke="var(--border)" />
        <Line
          type="monotone"
          dataKey="ideal"
          stroke="var(--text-muted)"
          strokeDasharray="5 5"
          strokeWidth={1.5}
          dot={false}
          name="Ideal"
          {...animation}
        />
        <Line
          type="monotone"
          dataKey="actual"
          stroke="var(--status-progress)"
          strokeWidth={2}
          dot={{ fill: "var(--status-progress)", r: 3 }}
          activeDot={{ r: 5 }}
          name="Actual"
          {...animation}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
