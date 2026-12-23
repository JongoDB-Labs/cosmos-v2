-- USMCPO-102: move every board off the reserved slug `new`.
--
-- `/boards/new` is the new-board page, a static route that Next.js matches
-- before `[boardId]`, so a board whose slug is `new` could never be opened: its
-- tab, and its id URL (which redirects to the slug), landed on the template
-- gallery. uniqueBoardSlug now skips reserved slugs (RESERVED_BOARD_SLUGS in
-- src/lib/templates/slugify.ts); this moves boards that already hold one, for
-- example from the 20260703000000_backfill_board_slugs backfill.
--
-- Each such board gets the smallest free `new-N` in its project, N from 2 up,
-- the same choice uniqueBoardSlug makes. Slugs are unique per project, so there
-- is at most one `new` per project. A project with B boards holds at most B-1
-- other `new-N`, so 2..B+2 always has a free N. Only the slug changes; the
-- name, id and every other column stay as they were. A second run finds no
-- `new` and does nothing.
--
-- ONE statement, on purpose. `prisma migrate deploy` may send a file's
-- statements one at a time (see 20261110200000_purge_orphan_work_items); a top
-- level LOCK would then fail outside a transaction, or end before the UPDATE.
-- A single DO block applies whole or not at all.
-- reserved-board-slugs.migration.test.ts pins the shape.
DO $$
BEGIN
    -- Wait at most 10s for the lock, so a long board write in progress cannot
    -- make every board write queue behind this. On a timeout the block rolls
    -- back whole; mark it rolled back (`prisma migrate resolve --rolled-back`)
    -- and deploy again.
    SET LOCAL lock_timeout = '10s';

    -- Board writes (not reads) wait until this commits, so a board created by
    -- an old pod mid-deploy cannot take the chosen `new-N` under the UPDATE.
    LOCK TABLE boards IN SHARE ROW EXCLUSIVE MODE;

    UPDATE boards b
    SET slug = (
        SELECT 'new-' || MIN(n)
        FROM generate_series(2, (SELECT count(*) FROM boards c WHERE c.project_id = b.project_id) + 2) AS n
        WHERE NOT EXISTS (
            SELECT 1 FROM boards o
            WHERE o.project_id = b.project_id AND o.slug = 'new-' || n
        )
    )
    WHERE b.slug = 'new';
END $$;
