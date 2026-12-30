// @vitest-environment jsdom
//
// USMCPO-117 E: chart text reads in the app's text colours, not the series
// colour Recharts gives it. Rendered through Recharts' own default tooltip and
// legend content, so a change in how Recharts applies these props shows here.
// jsdom keeps `var(...)` values as written.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { DefaultLegendContent, DefaultTooltipContent, Pie, PieChart } from "recharts";
import { CHART_TOOLTIP, chartLegendText, PieLabel } from "./chart-text";

afterEach(cleanup);

const RED = "#ff0000";

describe("CHART_TOOLTIP through Recharts' default tooltip", () => {
  it("the box is the overlay with --text; the label and every row are --text, not the series red", () => {
    const { container } = render(
      <DefaultTooltipContent
        {...CHART_TOOLTIP}
        label="Mon"
        payload={[
          { name: "Open", value: 3, color: RED, dataKey: "open", graphicalItemId: "open" },
          { name: "Done", value: 5, color: RED, dataKey: "done", graphicalItemId: "done" },
        ]}
      />,
    );
    const box = container.querySelector(".recharts-default-tooltip") as HTMLElement;
    expect(box).not.toBeNull();
    expect([box.style.backgroundColor, box.style.color]).toEqual(["var(--overlay)", "var(--text)"]);
    const label = container.querySelector(".recharts-tooltip-label") as HTMLElement;
    expect([label.textContent, label.style.color]).toEqual(["Mon", "var(--text)"]);
    const rows = [...container.querySelectorAll<HTMLElement>(".recharts-tooltip-item")];
    expect(rows.map((r) => [r.textContent, r.style.color])).toEqual([
      ["Open : 3", "var(--text)"],
      ["Done : 5", "var(--text)"],
    ]);
  });

  it("control: without CHART_TOOLTIP, Recharts colours the row with the series", () => {
    const { container } = render(
      <DefaultTooltipContent label="Mon" payload={[{ name: "Open", value: 3, color: RED, dataKey: "open", graphicalItemId: "open" }]} />,
    );
    expect((container.querySelector(".recharts-tooltip-item") as HTMLElement).style.color).toBe("rgb(255, 0, 0)");
  });
});

describe("chartLegendText through Recharts' default legend", () => {
  it("the span the formatter returns is --text at the given size; Recharts' own wrapper keeps the series colour", () => {
    const { container } = render(
      <DefaultLegendContent
        payload={[{ value: "Opened", color: RED, type: "circle" }]}
        formatter={(v) => chartLegendText(v, 11)}
      />,
    );
    const wrapper = container.querySelector(".recharts-legend-item-text") as HTMLElement;
    expect(wrapper.style.color).toBe("rgb(255, 0, 0)");
    const inner = wrapper.firstElementChild as HTMLElement;
    expect(inner.tagName).toBe("SPAN");
    expect([inner.textContent, inner.style.color, inner.style.fontSize]).toEqual(["Opened", "var(--text)", "11px"]);
  });

  it("no size given: no font size, so the legend's wrapper size applies", () => {
    const { container } = render(<>{chartLegendText("Opened")}</>);
    const span = container.firstElementChild as HTMLElement;
    expect([span.style.color, span.style.fontSize]).toEqual(["var(--text)", ""]);
  });
});

describe("PieLabel", () => {
  it("inside a real Recharts pie, each slice label is --text with the caller's text", () => {
    const data = [
      { name: "Fixed", amount: 1 },
      { name: "T&M", amount: 3 },
    ];
    const { container } = render(
      <PieChart width={400} height={300}>
        <Pie
          data={data}
          dataKey="amount"
          nameKey="name"
          cx="50%"
          cy="50%"
          outerRadius={80}
          fill={RED}
          isAnimationActive={false}
          label={<PieLabel text={(s) => `${String(s.name)} (${((s.percent ?? 0) * 100).toFixed(0)}%)`} />}
        />
      </PieChart>,
    );
    const labels = [...container.querySelectorAll(".recharts-pie-label-text")];
    expect(labels.map((l) => [l.textContent, l.getAttribute("fill")])).toEqual([
      ["Fixed (25%)", "var(--text)"],
      ["T&M (75%)", "var(--text)"],
    ]);
    // Recharts' default position: it handed the label a point and an anchor.
    for (const l of labels) {
      for (const axis of ["x", "y"]) {
        const v = l.getAttribute(axis);
        expect(v, `label ${axis}`).not.toBeNull();
        expect(Number.isFinite(Number(v)), `label ${axis} = ${v}`).toBe(true);
      }
      expect(l.getAttribute("text-anchor")).toMatch(/^(start|end)$/);
    }
  });
});
