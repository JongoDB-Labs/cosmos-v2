"use client";

import { useState, useEffect, useMemo } from "react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "@/components/charts/lazy-recharts";
import { Activity } from "lucide-react";
import {
  BoardToolbar,
  BoardToolbarMeta,
  BoardToolbarTitle,
} from "@/components/boards/shared/board-toolbar";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadError } from "@/components/ui/load-error";
import type { WorkItem, Board, BoardColumn } from "@/types/models";
import { cumulativeFlow, type CfdCategory } from "@/lib/dashboard/cfd";
import { fetchErrorOf } from "@/lib/query/json-fetcher";

interface CfdViewProps {
  orgId: string;
  projectId: string;
  projectKey: string;
  boardId: string;
}

const categoryColorMap: Record<string, string> = {
  TODO: "#6b7280",
  IN_PROGRESS: "#3b82f6",
  DONE: "#22c55e",
  CANCELLED: "#ef4444",
};

const categoryOrder = ["DONE", "IN_PROGRESS", "TODO", "CANCELLED"];

export function CfdView({ orgId, projectId, projectKey, boardId }: CfdViewProps) {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [columns, setColumns] = useState<BoardColumn[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped by "Try again" to re-run the load below.
  const [reloadKey, setReloadKey] = useState(0);

  const basePath = `/api/v1/orgs/${orgId}/projects/${projectId}`;

  useEffect(() => {
    let cancelled = false;

    async function fetchData() {
      setLoading(true);
      setError(null);

      try {
        const [boardRes, itemsRes] = await Promise.all([
          fetch(`${basePath}/boards/${boardId}`),
          fetch(`${basePath}/work-items`),
        ]);

        if (!boardRes.ok) throw await fetchErrorOf(boardRes, "Failed to load board");
        if (!itemsRes.ok) throw await fetchErrorOf(itemsRes, "Failed to load work items");

        const boardData: Board = await boardRes.json();
        const itemsData: WorkItem[] = await itemsRes.json();

        if (cancelled) return;

        setColumns(
          (boardData.columns ?? []).sort((a, b) => a.sortOrder - b.sortOrder)
        );
        setItems(itemsData);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Unknown error");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    fetchData();
    return () => { cancelled = true; };
  }, [orgId, projectId, boardId, basePath, reloadKey]);

  const columnCategoryMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of columns) {
      map.set(c.key, c.category);
    }
    return map;
  }, [columns]);

  // The last 30 days, approximated from createdAt / completedAt (this view has
  // no status history; dashboards' CFD panel feeds the same function real
  // transitions).
  const { cfdData, categories, hasHistory } = useMemo(() => {
    if (items.length === 0) {
      return { cfdData: [], categories: [], hasHistory: false };
    }
    const flow = cumulativeFlow({
      items,
      category: (key) => (columnCategoryMap.get(key) ?? "TODO") as CfdCategory,
      end: new Date(),
      days: 30,
    });
    const dates = items.map((i) => new Date(i.createdAt).getTime());
    const cats = categoryOrder.filter((c) => flow.categories.includes(c as CfdCategory));
    const data = flow.points.map((p) => {
      const entry: Record<string, string | number> = {
        date: new Date(`${p.date}T12:00:00Z`).toLocaleDateString("default", { month: "short", day: "numeric" }),
      };
      for (const cat of cats) entry[cat] = p.counts[cat as CfdCategory] ?? 0;
      return entry;
    });
    // More than a day between the oldest and newest item: there is a history to show.
    return { cfdData: data, categories: cats, hasHistory: Math.max(...dates) - Math.min(...dates) > 86400000 };
  }, [items, columnCategoryMap]);

  if (loading) return <CfdSkeleton />;

  if (error) {
    return (
      <LoadError
        title="Failed to load board"
        description={error}
        onRetry={() => setReloadKey((k) => k + 1)}
      />
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* This board has no controls at all, but it still gets the shared band
          so its header is the same height as every other board's toolbar. */}
      <BoardToolbar>
        <BoardToolbarTitle icon={Activity}>Cumulative Flow Diagram</BoardToolbarTitle>
        <BoardToolbarMeta>
          {hasHistory
            ? "Item distribution over the last 30 days"
            : "Current distribution shown (add items over time to see flow trends)"}
        </BoardToolbarMeta>
      </BoardToolbar>

      {items.length === 0 ? (
        /* The chrome above stays. This used to be an early return that replaced
           the whole view, title included — the same shape fixed for the RAID log
           and the roadmap in 2.509.1, and the reason the a11y scan could not
           find this board's title to anchor on. */
        <div className="flex flex-1 items-center justify-center">
          <p className="text-sm text-muted-foreground">
            No work items to display. Add items to see the cumulative flow diagram.
          </p>
        </div>
      ) : (
      <div className="board-end-pad flex-1 p-4 min-h-0 [--board-end-base:1rem]">
        {/* board-end-pad: Team layout's room for the Claude button, as padding
            so the 100%-high chart shrinks instead of overflowing (globals.css). */}
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={cfdData}
            stackOffset="none"
            margin={{ top: 8, right: 16, bottom: 0, left: -10 }}
          >
            <XAxis
              dataKey="date"
              tick={{ fontSize: 11, fill: "var(--text-muted)" }}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={{ fontSize: 11, fill: "var(--text-muted)" }}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: "var(--overlay)",
                border: "1px solid var(--border)",
                borderRadius: "8px",
                fontSize: "12px",
              }}
            />
            <Legend
              verticalAlign="top"
              height={36}
              iconType="rect"
              iconSize={10}
              formatter={(value: string) => (
                <span style={{ color: "var(--text)", fontSize: "11px" }}>
                  {value.replace("_", " ")}
                </span>
              )}
            />
            {categories.map((cat) => (
              <Area
                key={cat}
                type="monotone"
                dataKey={cat}
                stackId="1"
                fill={categoryColorMap[cat] ?? "#6b7280"}
                stroke={categoryColorMap[cat] ?? "#6b7280"}
                fillOpacity={0.6}
                name={cat.replace("_", " ")}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      )}
    </div>
  );
}

function CfdSkeleton() {
  return (
    <div className="flex flex-col h-full">
      <BoardToolbar>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-3 w-64 mt-2" />
      </BoardToolbar>
      <div className="flex-1 p-4">
        <Skeleton className="h-full w-full" />
      </div>
    </div>
  );
}
