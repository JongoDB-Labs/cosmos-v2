import { describe, expect, it } from "vitest";
import { channelScopedAuth, detectBotMention, NOTETAKER_TOOLS } from "./bot-runner";
import { stubAuth } from "@/lib/testing/tool-auth";

describe("detectBotMention", () => {
  it("fires on a deliberate @mention at the start", () => {
    expect(detectBotMention("@ai what's our status?")).toBe("assistant");
    expect(detectBotMention("@assistant help")).toBe("assistant");
    expect(detectBotMention("@notetaker")).toBe("notetaker");
  });

  it("fires mid-sentence when preceded by whitespace", () => {
    expect(detectBotMention("hey @ai please summarize")).toBe("assistant");
    expect(detectBotMention("ok @notetaker, capture this")).toBe("notetaker");
  });

  it("is case-insensitive", () => {
    expect(detectBotMention("@AI go")).toBe("assistant");
    expect(detectBotMention("@NoteTaker go")).toBe("notetaker");
  });

  it("allows trailing punctuation that is not a domain/handle char", () => {
    expect(detectBotMention("@ai!")).toBe("assistant");
    expect(detectBotMention("@ai?")).toBe("assistant");
    expect(detectBotMention("@ai, thoughts?")).toBe("assistant");
  });

  it("does NOT fire on email/domain tokens (the @ai.com false-positive)", () => {
    expect(detectBotMention("ping @ai.com about the invoice")).toBeNull();
    expect(detectBotMention("CC x @ai.company for this")).toBeNull();
    expect(detectBotMention("see @assistant-bot.example")).toBeNull();
    expect(detectBotMention("mail x@ai.com")).toBeNull(); // no space before @ → no match
  });

  it("does NOT fire when the keyword runs into another word", () => {
    expect(detectBotMention("@ainsley said hi")).toBeNull();
    expect(detectBotMention("@assistants meeting")).toBeNull();
    expect(detectBotMention("@notetakers list")).toBeNull();
  });

  it("returns null when there is no mention", () => {
    expect(detectBotMention("")).toBeNull();
    expect(detectBotMention("just a normal message")).toBeNull();
    expect(detectBotMention("email me at bob@example.com")).toBeNull();
  });

  it("note-taker takes precedence when both are present", () => {
    expect(detectBotMention("@notetaker and @ai")).toBe("notetaker");
  });
});

// The Note-taker's notes go to every reader of the channel, so its tools run
// under the channel's project and nothing else.
describe("channelScopedAuth", () => {
  const base = () => stubAuth("o1", "u1", { orgRole: "ADMIN", permissions: 7n, isApiKey: false });

  it("a linked channel: only the channel's project", () => {
    expect(channelScopedAuth(base(), "p").projectScope).toEqual(["p"]);
  });

  it("an unlinked channel or DM: no project", () => {
    expect(channelScopedAuth(base(), null).projectScope).toEqual([]);
  });

  it("intersects with a key's scope", () => {
    const auth = { ...base(), projectScope: ["p", "q"] };
    expect(channelScopedAuth(auth, "p").projectScope).toEqual(["p"]);
  });

  it("never widens a key's scope", () => {
    const auth = { ...base(), projectScope: ["q"] };
    expect(channelScopedAuth(auth, "p").projectScope).toEqual([]);
  });

  it("does not change the input, and keeps every other field", () => {
    const auth = { ...base(), projectScope: ["p", "q"] };
    const snapshot = structuredClone(auth);
    const out = channelScopedAuth(auth, "p");
    expect(auth).toEqual(snapshot);
    expect(out).not.toBe(auth);
    expect({ ...out, projectScope: snapshot.projectScope }).toEqual(snapshot);
  });
});

describe("NOTETAKER_TOOLS", () => {
  it("has no semantic_search (it returns notes, and contracts and meetings with no project, which no project limit binds)", () => {
    expect(NOTETAKER_TOOLS.has("semantic_search")).toBe(false);
  });

  it("is exactly the expected list, so a new tool is a conscious choice", () => {
    expect([...NOTETAKER_TOOLS].sort()).toEqual([
      "create_work_item",
      "draft_work_item_batch",
      "generate_interval_brief",
      "list_intervals",
      "list_projects",
      "list_work_items",
      "query_intervals",
      "query_work_items",
    ]);
  });
});
