// @vitest-environment jsdom
//
// One MergeWorkItemDialog reused for several items (as a routine's duplicate
// pairs use it): a target chosen for one item must never carry to the next,
// whichever way the dialog closed. Otherwise Merge opens enabled with the
// previous item's target, and a click merges into the wrong item.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, within, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MergeWorkItemDialog } from "./merge-work-item-dialog";

type Pair = { a: { id: string; key: string }; b: { id: string; ticketNumber: number; title: string } };
const pairs: Pair[] = [
  { a: { id: "A1", key: "X-1" }, b: { id: "B1", ticketNumber: 2, title: "first survivor" } },
  { a: { id: "A2", key: "X-3" }, b: { id: "B2", ticketNumber: 4, title: "second survivor" } },
];

/** One dialog, no key, closed by clearing the pair: the reuse the dialog must survive. */
function Harness({ confirmed }: { confirmed: { a: string; into: string }[] }) {
  const [merging, setMerging] = useState<Pair | null>(null);
  return (
    <div>
      {pairs.map((p) => (
        <button key={p.a.id} onClick={() => setMerging(p)}>{`Open ${p.a.id}`}</button>
      ))}
      <MergeWorkItemDialog
        open={!!merging}
        onClose={() => setMerging(null)}
        onConfirm={(intoId) => {
          confirmed.push({ a: merging!.a.id, into: intoId });
          setMerging(null);
        }}
        pending={false}
        sourceLabel={merging?.a.key ?? ""}
        candidates={merging ? [{ id: merging.b.id, ticketNumber: merging.b.ticketNumber, title: merging.b.title }] : []}
      />
    </div>
  );
}

afterEach(cleanup);

describe("MergeWorkItemDialog, reused for a second item", () => {
  for (const closeVia of ["Merge", "Keep both"] as const) {
    it(`opens with nothing chosen after the first closed via ${closeVia}`, async () => {
      const confirmed: { a: string; into: string }[] = [];
      const user = userEvent.setup();
      render(<Harness confirmed={confirmed} />);

      await user.click(screen.getByText("Open A1"));
      const first = await screen.findByRole("dialog");
      expect(within(first).getByRole("button", { name: "Merge" })).toBeDisabled();
      await user.click(within(first).getByLabelText("Merge into"));
      await user.click(await screen.findByText("#2 first survivor"));
      await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Merge" })).toBeEnabled());
      await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: closeVia }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      await user.click(screen.getByText("Open A2"));
      const second = await screen.findByRole("dialog");
      expect(within(second).getByRole("button", { name: "Merge" })).toBeDisabled();
      expect(confirmed).toEqual(closeVia === "Merge" ? [{ a: "A1", into: "B1" }] : []);
    });
  }
});
