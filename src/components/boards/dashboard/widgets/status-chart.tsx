"use client";

import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from "@/components/charts/lazy-recharts";
import { CHART_TOOLTIP, chartLegendText } from "@/components/charts/chart-text";

interface StatusChartProps {
  data: Array<{ name: string; value: number; color: string }>;
  /** Drill-down: fired with the segment's `name` when a slice is clicked. */
  onSliceClick?: (name: string) => void;
}

export function StatusChart({ data, onSliceClick }: StatusChartProps) {
  if (data.length === 0 || data.every((d) => d.value === 0)) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-muted-foreground">
        No data available
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie
          data={data}
          cx="50%"
          cy="50%"
          innerRadius={40}
          outerRadius={70}
          paddingAngle={2}
          dataKey="value"
          nameKey="name"
          onClick={onSliceClick ? (d: { name?: string }) => d?.name && onSliceClick(d.name) : undefined}
          className={onSliceClick ? "cursor-pointer" : undefined}
        >
          {data.map((entry, index) => (
            <Cell key={`cell-${index}`} fill={entry.color} />
          ))}
        </Pie>
        <Tooltip {...CHART_TOOLTIP} />
        <Legend
          verticalAlign="bottom"
          height={36}
          iconType="circle"
          iconSize={8}
          formatter={(value: string) => chartLegendText(value, 11)}
        />
      </PieChart>
    </ResponsiveContainer>
  );
}
