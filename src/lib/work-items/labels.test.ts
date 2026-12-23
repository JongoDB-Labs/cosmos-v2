import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "@/lib/db/client";
import { createFixtureWorkItem } from "@/lib/testing/db-fixtures";
import {
  normalizeLabelNames,
  recomputeTagMirror,
  setLabelsForMany,
  resolveLabels,
  setWorkItemLabels,
} from "./labels";
import { withLockCycle } from "@/lib/testing/lock-cycle";

describe("normalizeLabelNames", () => {
  it("trims, drops blanks, and folds case-variants to the first spelling seen", () => {
    expect(normalizeLabelNames([" Security ", "security", "SECURITY"])).toEqual([
      "Security",
    ]);
    expect(normalizeLabelNames(["a", "", "   ", "b"])).toEqual(["a", "b"]);
    expect(normalizeLabelNames([])).toEqual([]);
  });
});

describe("work-item labels (e2e DB)", () => {
  const created: { workItemIds: string[]; labelIds: string[] } = {
    workItemIds: [],
    labelIds: [],
  };

  afterAll(async () => {
    await prisma.workItem
      .deleteMany({ where: { id: { in: created.workItemIds } } })
      .catch(() => undefined);
    await prisma.label
      .deleteMany({ where: { id: { in: created.labelIds } } })
      .catch(() => undefined);
  });

  async function makeItem() {
    const org = await prisma.organization.findFirstOrThrow({ where: { slug: "test-org" } });
    const project = await prisma.project.findFirstOrThrow({ where: { orgId: org.id } });
    const type = await prisma.workItemType.findFirstOrThrow({
      where: { OR: [{ orgId: org.id }, { orgId: null }] },
    });
    const author = await prisma.user.findFirstOrThrow({ where: { email: "alice@test.local" } });
    // See the note in db-fixtures: `max + 1` computed inline races the other
    // DB-backed spec files, which resolve the same org and the same project.
    const item = await createFixtureWorkItem({
      orgId: org.id,
      projectId: project.id,
      workItemTypeId: type.id,
      createdById: author.id,
      title: `labels fixture ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      columnKey: "todo",
    });
    created.workItemIds.push(item.id);
    return { org, item };
  }

  function track(labels: { id: string }[]) {
    created.labelIds.push(...labels.map((l) => l.id));
  }

  it("creates a label once and reuses it for any case-variant", async () => {
    const { org } = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    const first = await resolveLabels(prisma, org.id, [`Sec-${suffix}`]);
    const second = await resolveLabels(prisma, org.id, [`SEC-${suffix}`]);
    track(first);

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    // The whole point of the functional unique index: one row, not two.
    expect(second[0].id).toBe(first[0].id);
    // And the catalogue keeps its original spelling rather than the caller's.
    expect(second[0].name).toBe(`Sec-${suffix}`);
  });

  it("writes BOTH sides — the join rows and the tags mirror", async () => {
    const { org, item } = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    track(await setWorkItemLabels(prisma, org.id, item.id, [`Alpha-${suffix}`, `Beta-${suffix}`], { actorId: null, source: "SYSTEM" }));

    const joins = await prisma.workItemLabel.findMany({
      where: { workItemId: item.id },
      include: { label: true },
    });
    const after = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });

    expect(joins.map((j) => j.label.name).sort()).toEqual([
      `Alpha-${suffix}`,
      `Beta-${suffix}`,
    ]);
    // The mirror is what RAID, the AI tools and ingest still read. If this
    // drifts from the join rows, a label filters but disappears from RAID.
    expect([...after.tags].sort()).toEqual([`Alpha-${suffix}`, `Beta-${suffix}`]);
  });

  it("replaces rather than appends, and clears both sides when set to nothing", async () => {
    const { org, item } = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    track(await setWorkItemLabels(prisma, org.id, item.id, [`Keep-${suffix}`, `Drop-${suffix}`], { actorId: null, source: "SYSTEM" }));
    track(await setWorkItemLabels(prisma, org.id, item.id, [`Keep-${suffix}`], { actorId: null, source: "SYSTEM" }));

    let joins = await prisma.workItemLabel.findMany({
      where: { workItemId: item.id },
      include: { label: true },
    });
    let after = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(joins.map((j) => j.label.name)).toEqual([`Keep-${suffix}`]);
    expect(after.tags).toEqual([`Keep-${suffix}`]);

    // Clearing is the case an empty IN-list would silently get wrong.
    await setWorkItemLabels(prisma, org.id, item.id, [], { actorId: null, source: "SYSTEM" });
    joins = await prisma.workItemLabel.findMany({
      where: { workItemId: item.id },
      include: { label: true },
    });
    after = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(joins).toHaveLength(0);
    expect(after.tags).toEqual([]);
  });

  // The org-wide operations change the LABEL while the assignments stay put, so
  // the mirror has to be rebuilt separately. These cover what the rename and
  // delete routes depend on.
  it("rebuilds the mirror after a label is renamed", async () => {
    const { org, item } = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    const labels = await setWorkItemLabels(prisma, org.id, item.id, [`Sec-${suffix}`], { actorId: null, source: "SYSTEM" });
    track(labels);

    await prisma.label.update({
      where: { id: labels[0].id },
      data: { name: `Security-${suffix}` },
    });
    // Renaming alone leaves the mirror stale — this is the step the route owes.
    await recomputeTagMirror(prisma, [item.id], { actorId: null, source: "SYSTEM" });

    const after = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.tags).toEqual([`Security-${suffix}`]);
  });

  it("drops a deleted label from the mirror, keeping the others", async () => {
    const { org, item } = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    const labels = await setWorkItemLabels(prisma, org.id, item.id, [
      `Gone-${suffix}`,
      `Stays-${suffix}`,
    ], { actorId: null, source: "SYSTEM" });
    track(labels);
    const doomed = labels.find((l) => l.name === `Gone-${suffix}`)!;

    // Cascade removes the join row but knows nothing about the mirror, so
    // without the recompute the label lingers on the RAID board forever.
    await prisma.label.delete({ where: { id: doomed.id } });
    await recomputeTagMirror(prisma, [item.id], { actorId: null, source: "SYSTEM" });

    const after = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.tags).toEqual([`Stays-${suffix}`]);
  });

  it("empties the mirror when the last label goes", async () => {
    const { org, item } = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    const labels = await setWorkItemLabels(prisma, org.id, item.id, [`Only-${suffix}`], { actorId: null, source: "SYSTEM" });
    track(labels);
    await prisma.label.delete({ where: { id: labels[0].id } });
    await recomputeTagMirror(prisma, [item.id], { actorId: null, source: "SYSTEM" });

    const after = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.tags).toEqual([]);
  });

  // Bulk edit can span 500 items a batch, so it uses a set-based path rather
  // than the per-item helper. Same semantics — replace, not merge.
  it("applies one label set across many items, and replaces what was there", async () => {
    const a = await makeItem();
    const b = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    track(await setWorkItemLabels(prisma, a.org.id, a.item.id, [`Old-${suffix}`], { actorId: null, source: "SYSTEM" }));
    track(await setLabelsForMany(prisma, a.org.id, [a.item.id, b.item.id], [
      `Bulk-${suffix}`,
    ], { actorId: null, source: "SYSTEM" }).then(() => resolveLabels(prisma, a.org.id, [`Bulk-${suffix}`, `Old-${suffix}`])));

    for (const id of [a.item.id, b.item.id]) {
      const joins = await prisma.workItemLabel.findMany({
        where: { workItemId: id },
        include: { label: true },
      });
      const row = await prisma.workItem.findUniqueOrThrow({ where: { id } });
      expect(joins.map((j) => j.label.name)).toEqual([`Bulk-${suffix}`]);
      // The first item's prior label must be GONE, not kept alongside.
      expect(row.tags).toEqual([`Bulk-${suffix}`]);
    }
  });

  it("clears every item's labels when the bulk set is empty", async () => {
    const a = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);
    track(await setWorkItemLabels(prisma, a.org.id, a.item.id, [`Doomed-${suffix}`], { actorId: null, source: "SYSTEM" }));

    await setLabelsForMany(prisma, a.org.id, [a.item.id], [], { actorId: null, source: "SYSTEM" });

    const joins = await prisma.workItemLabel.findMany({ where: { workItemId: a.item.id } });
    const row = await prisma.workItem.findUniqueOrThrow({ where: { id: a.item.id } });
    expect(joins).toHaveLength(0);
    expect(row.tags).toEqual([]);
  });

  it("stores the catalogue's spelling in the mirror, not the caller's", async () => {
    const { org, item } = await makeItem();
    const suffix = Math.random().toString(36).slice(2, 8);

    track(await resolveLabels(prisma, org.id, [`Security-${suffix}`]));
    // Caller uses a different case; the mirror must not reintroduce a variant
    // the migration just collapsed.
    await setWorkItemLabels(prisma, org.id, item.id, [`security-${suffix}`], { actorId: null, source: "SYSTEM" });

    const after = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.tags).toEqual([`Security-${suffix}`]);
  });

  /** Track every label of the org with one of these names, whatever happened (cleanup). */
  async function trackNames(orgId: string, names: string[]) {
    track(await prisma.label.findMany({ where: { orgId, name: { in: names } }, select: { id: true } }));
  }

  // USMCPO-99: every writer inserts new labels in the database's lower(name)
  // order, so two writers adding the same new labels in different orders wait
  // on each other instead of deadlocking.
  it("crossed orders do not deadlock: new labels are inserted in lower(name) order", async () => {
    const org = await prisma.organization.findFirstOrThrow({ where: { slug: "test-org" } });
    const rand = Math.random().toString(36).slice(2, 8);
    // "p" sorts before "Q" by lower(); byte order ("C") puts "Q" first.
    const [Q, p] = [`Q-${rand}`, `p-${rand}`];
    const insert = (tx: Parameters<typeof resolveLabels>[0], name: string) =>
      tx.$executeRaw`INSERT INTO labels (org_id, name) VALUES (${org.id}::uuid, ${name})`;
    try {
      const { result, holderEnd } = await withLockCycle({
        hold: (tx) => insert(tx, p),
        then: (tx) => insert(tx, Q),
        finish: "commit",
        // Given Q first: with the order, it still inserts p first, waits on the holder, and holds nothing.
        start: () => prisma.$transaction((tx) => resolveLabels(tx, org.id, [Q, p]), { timeout: 10_000, maxWait: 10_000 }),
      });
      expect(holderEnd).toBe("committed");
      if (result.status === "rejected") throw result.reason;
      expect(result.value.map((l) => l.name).sort()).toEqual([Q, p].sort());
      for (const name of [Q, p]) expect(await prisma.label.count({ where: { orgId: org.id, name } })).toBe(1);
    } finally {
      await trackNames(org.id, [Q, p]);
    }
  }, 20_000);

  it("names equal to Postgres but not to JavaScript: one label, the first spelling given", async () => {
    const org = await prisma.organization.findFirstOrThrow({ where: { slug: "test-org" } });
    const rand = Math.random().toString(36).slice(2, 8);
    // JavaScript folds the final sigma differently, so it keeps both; lower() makes them one.
    const names = [`ΟΔΟΣ-${rand}`, `οδοσ-${rand}`];
    try {
      expect(normalizeLabelNames(names)).toHaveLength(2);
      const labels = await resolveLabels(prisma, org.id, names);
      expect(labels.map((l) => l.name)).toEqual([names[0]]);
      expect(await prisma.label.count({ where: { orgId: org.id, name: { in: names } } })).toBe(1);
    } finally {
      await trackNames(org.id, names);
    }
  });
});
