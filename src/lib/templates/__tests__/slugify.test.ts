import { describe, it, expect, vi, beforeEach } from "vitest";

// uniqueBoardSlug asks the DB whether a candidate is taken. The mock answers
// "taken" only for the slugs a case lists, so the loop always ends.
const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: { board: { findFirst } } }));

import { slugify, uniqueBoardSlug } from "../slugify";

let taken = new Set<string>();
beforeEach(() => {
  taken = new Set();
  findFirst.mockReset();
  findFirst.mockImplementation(async ({ where }: { where: { slug: string } }) =>
    taken.has(where.slug) ? { id: `board-${where.slug}` } : null,
  );
});

describe("slugify", () => {
  it("lowercases and replaces non-alphanumeric with dashes", () => {
    expect(slugify("My Cool Template!")).toBe("my-cool-template");
  });

  it("trims leading and trailing dashes", () => {
    expect(slugify("--hello--")).toBe("hello");
  });

  it("truncates to 50 characters", () => {
    const long = "a".repeat(60);
    expect(slugify(long).length).toBe(50);
  });

  it("collapses consecutive dashes", () => {
    expect(slugify("a---b")).toBe("a-b");
  });

  it("handles empty string", () => {
    expect(slugify("")).toBe("");
  });

  it("handles unicode", () => {
    expect(slugify("Café Résumé")).toBe("caf-r-sum");
  });
});

describe("uniqueBoardSlug", () => {
  // `/boards/new` is a static route (the new-board page), and Next.js matches
  // it before `[boardId]`, so a board whose slug is `new` can never be opened.
  it("never gives a board the reserved slug `new`", async () => {
    expect(await uniqueBoardSlug("New", "p1")).toBe("new-2");
  });

  it.each(["NEW", " new ", "New!"])("treats %j as `new` too", async (name) => {
    expect(await uniqueBoardSlug(name, "p1")).toBe("new-2");
  });

  it("goes on to `new-3` when `new-2` is taken", async () => {
    taken = new Set(["new-2"]);
    expect(await uniqueBoardSlug("New", "p1")).toBe("new-3");
  });

  it("leaves names that only start with a reserved word alone", async () => {
    expect(await uniqueBoardSlug("Newsletter", "p1")).toBe("newsletter");
    expect(await uniqueBoardSlug("Kanban", "p1")).toBe("kanban");
  });

  it("still adds a suffix when a normal slug is taken", async () => {
    taken = new Set(["kanban"]);
    expect(await uniqueBoardSlug("Kanban", "p1")).toBe("kanban-2");
  });
});
