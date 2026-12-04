import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn(async () => ({ data: { id: "m1", threadId: "t1" } }));
vi.mock("@/lib/integrations/google", () => ({
  getGmailClient: vi.fn(async () => ({
    users: { settings: { sendAs: { list: async () => ({ data: { sendAs: [] } }) } }, messages: { send, get: vi.fn() } },
  })),
  getCalendarClient: vi.fn(),
  getDocsClient: vi.fn(),
  getDriveClient: vi.fn(),
  getPeopleClient: vi.fn(),
}));

import { sendEmail } from "./google";

const ctx = { userId: "u1", orgId: "o1" };
const sentHeaders = () => {
  const raw = (send.mock.calls[0] as unknown as [{ requestBody: { raw: string } }])[0].requestBody.raw;
  return Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString().split("\r\n\r\n")[0];
};

beforeEach(() => send.mockClear());

describe("sendEmail headers", () => {
  it.each([
    ["a line break in the subject", { to: "a@acme.us", subject: "Hi\r\nBcc: x@evil.example", body: "b" }],
    ["a line break in the recipients", { to: "a@acme.us\nBcc: x@evil.example", subject: "Hi", body: "b" }],
    ["a nested list of recipients", { to: "a@acme.us", bcc: [["x@evil.example"]], subject: "Hi", body: "b" }],
    ["a number as a recipient", { to: "a@acme.us", cc: 12345, subject: "Hi", body: "b" }],
  ])("refuses %s and sends nothing", async (_label, args) => {
    const out = await sendEmail(args as Record<string, unknown>, ctx);
    expect(out).toHaveProperty("error");
    expect(send).not.toHaveBeenCalled();
  });

  it("control: plain recipients, or a list of them, are sent as given", async () => {
    const out = await sendEmail({ to: ["a@acme.us", "b@acme.us"], bcc: "c@acme.us", subject: "Hi", body: "b" }, ctx);
    expect(out).toMatchObject({ success: true });
    const headers = sentHeaders();
    expect(headers).toContain("To: a@acme.us, b@acme.us");
    expect(headers).toContain("Bcc: c@acme.us");
  });
});
