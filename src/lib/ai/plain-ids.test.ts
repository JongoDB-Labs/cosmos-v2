import { expect, it } from "vitest";
import { plainIds } from "./plain-ids";

const A = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
it("puts every id in one form, and an id once in a list", () => {
  expect(plainIds({ id: A.toUpperCase(), userId: A.toUpperCase(), ids: [A, A.toUpperCase()], teamIds: [A.toUpperCase()], role: "LEAD" })).toEqual({ id: A, userId: A, ids: [A], teamIds: [A], role: "LEAD" });
});
it("leaves alone what isn't an id of ours, or isn't said to be an id", () => {
  const args = { replyToMessageId: "18C2aBcD", projectId: "OPS", channelId: "C0AbC", ids: ["X1", "x1"], title: A.toUpperCase(), note: null, count: 3 };
  expect(plainIds(args)).toEqual(args);
});
