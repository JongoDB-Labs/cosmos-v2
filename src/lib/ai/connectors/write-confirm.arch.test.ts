// Every connector tool that changes something outside Cosmos asks the user first:
// it is confirm-class, so the agent loop runs it only after the user answers a
// preview (see ../confirmation.ts), and chat bots are never offered it.
import { describe, it, expect } from "vitest";
import { connectorToolAccess, connectorToolDefs } from ".";
import { isConfirmClass } from "../confirm-class";

/**
 * Connector writes that run without asking, by the owner's decision: they create
 * something in the user's own account and notify nobody (calendar events are
 * created with no attendees and `sendUpdates: "none"`).
 */
const NO_CONFIRM_WRITES = ["create_calendar_event", "create_drive_folder"];

describe("connector writes need the user's confirmation", () => {
  const defs = [...connectorToolDefs("commercial"), ...connectorToolDefs("gov")];
  const writes = [...new Map(defs.map((d) => [d.name, d])).values()].filter((d) => connectorToolAccess(d.name) === "write");

  it("every connector write is confirm-class, except the named allowlist", () => {
    const unconfirmed = writes.filter((d) => !isConfirmClass(d)).map((d) => d.name).sort();
    expect(unconfirmed).toEqual([...NO_CONFIRM_WRITES].sort());
  });

  it("the allowlist names only real connector writes", () => {
    for (const n of NO_CONFIRM_WRITES) expect(connectorToolAccess(n), n).toBe("write");
  });
});
