// @vitest-environment node
//
// Email notifications: the pure parts. Which addresses can receive it, the
// unsubscribe token, and what the email says (titles only where allowed,
// escaped, one line, the same bytes every time).
import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { effectiveTypes, isSendableAddress, typeOnAtOf } from "./config";
import { buildNotificationEmail, oneLineTitle } from "./message";
import { newUnsubscribeKey, notifyUnsubscribeToken, parseNotifyUnsubscribeToken, verifyNotifyUnsubscribeMac } from "./token";
import { parseUnsubscribeToken, unsubscribeToken, verifyUnsubscribeMac } from "@/lib/query/subscription-email";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

describe("isSendableAddress", () => {
  it.each(["dana@example.com", " Dana@Example.COM ", "a.b+c@mail.example.dev", "x@sub-domain.example.org"])("takes %s", (a) => {
    expect(isSendableAddress(a)).toBe(true);
  });
  it.each([
    "", "dana", "dana@", "@example.com", "dana@example", "a@b@example.com", "dana smith@example.com", "a,b@example.com",
    "<dana@example.com>", '"dana"@example.com', "dana@exam\nple.com", "da\nna@example.com", "dana@exa mple.com",
    "sso-0123456789abcdef01234567@sso.local", "deleted-x@deleted.invalid", "bot@org.cosmos.local", "alice@test.local",
    "dana@vis.test", "dana@localhost", "me@foo.localhost", `${"a".repeat(250)}@example.com`,
  ])("refuses %j", (a) => {
    expect(isSendableAddress(a)).toBe(false);
  });
  it("refuses non-strings", () => {
    expect(isSendableAddress(null)).toBe(false);
    expect(isSendableAddress(undefined)).toBe(false);
  });
});

describe("what a member's choices mean", () => {
  it("types pinned to an old address count as none", () => {
    expect(effectiveTypes({ notifyTypes: ["assigned"], optedInEmail: "old@example.com" }, "new@example.com")).toEqual([]);
    expect(effectiveTypes({ notifyTypes: ["assigned", "bogus"], optedInEmail: "dana@example.com" }, " Dana@Example.com")).toEqual(["assigned"]);
    expect(effectiveTypes(null, "dana@example.com")).toEqual([]);
  });
  it("reads when a type was turned on; anything malformed is missing", () => {
    expect(typeOnAtOf({ assigned: "2026-12-22T10:00:00.000Z" }, "assigned")?.toISOString()).toBe("2026-12-22T10:00:00.000Z");
    expect(typeOnAtOf({ assigned: "nope" }, "assigned")).toBeNull();
    expect(typeOnAtOf({ assigned: 5 }, "assigned")).toBeNull();
    expect(typeOnAtOf([], "assigned")).toBeNull();
    expect(typeOnAtOf(null, "mentioned")).toBeNull();
  });
});

describe("the unsubscribe token", () => {
  const key = newUnsubscribeKey();

  it("round-trips, and only with its own key", () => {
    const t = notifyUnsubscribeToken(key, ORG, USER);
    const parsed = parseNotifyUnsubscribeToken(t)!;
    expect(parsed).toMatchObject({ orgId: ORG, userId: USER });
    expect(verifyNotifyUnsubscribeMac(key, parsed)).toBe(true);
    expect(verifyNotifyUnsubscribeMac(newUnsubscribeKey(), parsed)).toBe(false);
  });

  it("refuses malformed tokens before any lookup", () => {
    const t = notifyUnsubscribeToken(key, ORG, USER);
    for (const bad of [
      "", "x", t + ".x", t.slice(0, -1), t.replace(ORG, "not-a-uuid-at-all-not-a-uuid-at-all-xx"),
      `${ORG}.${USER}.${"A".repeat(42)}=`, `${ORG}.${USER}.${"A".repeat(44)}`, "a".repeat(300),
    ]) {
      expect(parseNotifyUnsubscribeToken(bad)).toBeNull();
    }
  });

  it("a filter-email token never passes as a notification token, nor the other way round", () => {
    // Same shape, different prefix inside the MAC.
    const filter = unsubscribeToken(key, ORG, USER);
    expect(verifyNotifyUnsubscribeMac(key, parseNotifyUnsubscribeToken(filter)!)).toBe(false);
    const ours = notifyUnsubscribeToken(key, ORG, USER);
    expect(verifyUnsubscribeMac(key, parseUnsubscribeToken(ours)!)).toBe(false);
    // And the MAC is what we say it is.
    const want = createHmac("sha256", key).update(`notify-unsubscribe:${ORG}:${USER}`).digest("base64url");
    expect(ours.endsWith(`.${want}`)).toBe(true);
  });
});

describe("the email", () => {
  const base = {
    type: "assigned" as const,
    key: "ACME-12",
    itemUrl: "https://cosmos.example.com/acme/work-items?item=abc",
    orgName: "Acme",
    manageUrl: "https://cosmos.example.com/acme/settings/profile",
    unsubscribeUrl: "https://cosmos.example.com/api/v1/unsubscribe/notifications/t",
  };

  it("shows the title when allowed, in the subject and the body", () => {
    const e = buildNotificationEmail({ ...base, title: "Fix the login loop" });
    expect(e.subject).toBe("Assigned to you: ACME-12 - Fix the login loop");
    expect(e.text).toContain("ACME-12: Fix the login loop");
    expect(e.text).toContain(base.itemUrl);
    expect(e.text).toContain("You get this because you turned on email notifications in COSMOS for Acme.");
    expect(e.text).toContain(`Manage: ${base.manageUrl}`);
    expect(e.text).toContain(`Unsubscribe: ${base.unsubscribeUrl}`);
  });

  it("says Restricted, and no title anywhere, when it isn't allowed", () => {
    const e = buildNotificationEmail({ ...base, type: "mentioned", title: null });
    expect(e.subject).toBe("You were mentioned: ACME-12");
    expect(e.text).toContain("ACME-12: Restricted");
    expect(e.html).toContain("Restricted");
  });

  it("escapes HTML and keeps the subject to one line of at most 150 characters", () => {
    const e = buildNotificationEmail({ ...base, title: `<script>x</script>\r\nBcc: evil@example.com ${"y".repeat(300)}`, orgName: `A&B "<i>"` });
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;");
    expect(e.html).toContain("A&amp;B &quot;&lt;i&gt;&quot;");
    expect(e.subject).not.toMatch(/[\r\n]/);
    expect(e.subject.length).toBeLessThanOrEqual("Assigned to you: ACME-12 - ".length + 150);
    expect(oneLineTitle("a\u0000b\u2028c\td")).toBe("a b c d");
  });

  it("is the same bytes every time for the same inputs", () => {
    const a = buildNotificationEmail({ ...base, title: "Same" });
    const b = buildNotificationEmail({ ...base, title: "Same" });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
