import { describe, it, expect, vi, beforeEach } from "vitest";

const { send, sendAsList, getMessage } = vi.hoisted(() => ({
  send: vi.fn(async () => ({ data: { id: "m1", threadId: "t1" } })),
  sendAsList: vi.fn(async () => ({ data: { sendAs: [] as { isPrimary?: boolean; signature?: string }[] } })),
  getMessage: vi.fn(),
}));
vi.mock("@/lib/integrations/google", () => ({
  getGmailClient: vi.fn(async () => ({
    users: { settings: { sendAs: { list: sendAsList } }, messages: { send, get: getMessage } },
  })),
  getCalendarClient: vi.fn(),
  getDocsClient: vi.fn(),
  getDriveClient: vi.fn(),
  getPeopleClient: vi.fn(),
}));

import { bindEmail, sendEmail } from "./google";

const bound = { text: "b" };
const ctx = { userId: "u1", orgId: "o1", confirmedBound: bound };
const sentRaw = () => {
  const raw = (send.mock.calls[0] as unknown as [{ requestBody: { raw: string; threadId?: string } }])[0].requestBody;
  return { mime: Buffer.from(raw.raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(), threadId: raw.threadId };
};
const sentHeaders = () => sentRaw().mime.split("\r\n\r\n")[0];
/** The sent body, base64 decoded. */
const sentBody = () => Buffer.from(sentRaw().mime.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8");

beforeEach(() => {
  send.mockClear();
  sendAsList.mockReset().mockResolvedValue({ data: { sendAs: [] } });
  getMessage.mockReset();
});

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

describe("sendEmail sends exactly what the preview showed", () => {
  it("sends the bound text as plain text (base64, CRLF), not the model's body, and looks nothing up", async () => {
    const text = "Hello <img src=https://t.example/p.gif> <b>hi</b>\n\n-- \nSig Bob";
    const out = await sendEmail({ to: "a@acme.us", subject: "Hi", body: "something else" }, { ...ctx, confirmedBound: { text } });
    expect(out).toMatchObject({ success: true });
    const headers = sentHeaders();
    expect(headers).toContain("Content-Type: text/plain; charset=utf-8");
    expect(headers).toContain("Content-Transfer-Encoding: base64");
    expect(headers).not.toContain("text/html");
    expect(sentBody()).toBe(text.replace(/\n/g, "\r\n"));
    // The signature and the thread were bound at preview: nothing is fetched now.
    expect(sendAsList).not.toHaveBeenCalled();
    expect(getMessage).not.toHaveBeenCalled();
  });

  it("refuses without a confirmed preview, and sends nothing (a model argument of that name is not one)", async () => {
    const args = { to: "a@acme.us", subject: "Hi", body: "b", confirmedBound: { text: "x" } };
    const out = await sendEmail(args, { userId: "u1", orgId: "o1" });
    expect(out).toHaveProperty("error");
    expect(String((out as { error: string }).error)).toMatch(/confirmed preview/);
    expect(send).not.toHaveBeenCalled();
  });

  it("uses the bound thread headers, and refuses a bound header with a line break", async () => {
    await sendEmail({ to: "a@acme.us", subject: "Re", body: "b" }, { ...ctx, confirmedBound: { text: "b", threadId: "th-9", inReplyTo: "<m1@x>" } });
    expect(sentHeaders()).toContain("In-Reply-To: <m1@x>");
    expect(sentRaw().threadId).toBe("th-9");
    send.mockClear();
    const out = await sendEmail({ to: "a@acme.us", subject: "Re", body: "b" }, { ...ctx, confirmedBound: { text: "b", inReplyTo: "<m1@x>\r\nBcc: x@evil.example" } });
    expect(out).toHaveProperty("error");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("bindEmail: what the preview resolves", () => {
  it("appends the Gmail signature as plain text", async () => {
    sendAsList.mockResolvedValue({ data: { sendAs: [{ isPrimary: true, signature: 'Sig <b>Bob</b> <a href="https://x.example">site</a>' }] } });
    expect(await bindEmail({ body: "Hello" }, ctx)).toEqual({ text: "Hello\n\n-- \nSig Bob site (https://x.example)" });
  });

  it("binds the thread of a reply, and drops a Message-ID with a line break", async () => {
    getMessage.mockResolvedValue({ data: { threadId: "th-1", payload: { headers: [{ name: "Message-ID", value: "<a@x>" }] } } });
    expect(await bindEmail({ body: "b", replyToMessageId: "m1" }, ctx)).toEqual({ text: "b", threadId: "th-1", inReplyTo: "<a@x>" });
    getMessage.mockResolvedValue({ data: { threadId: "th-1", payload: { headers: [{ name: "Message-ID", value: "<a@x>\r\nBcc: e@evil.example" }] } } });
    expect(await bindEmail({ body: "b", replyToMessageId: "m1" }, ctx)).toEqual({ text: "b", threadId: "th-1" });
  });

  it("a failed thread lookup binds no thread (sent as a new email)", async () => {
    getMessage.mockRejectedValue(new Error("Not Found"));
    expect(await bindEmail({ body: "b", replyToMessageId: "m1" }, ctx)).toEqual({ text: "b" });
  });
});
