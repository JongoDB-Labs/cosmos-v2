// @vitest-environment node
//
// Resend-backed transactional email sender — the swappable seam
// invitation-email.ts (and any future transactional mail) sends through instead
// of an individual user's personal mailbox. Exercises the real global `fetch` via
// vi.stubGlobal so no network call ever leaves the process; asserts the exact
// request shape Resend expects, the throw-on-failure / throw-when-unconfigured
// contracts, AND the config-resolution precedence: a usable PER-ORG config
// (mocked getOrgEmailConfig) wins, else the deployment-wide env is used. The
// per-org config lookup is mocked so this file never touches prisma/the vault.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getOrgEmailConfig } = vi.hoisted(() => ({ getOrgEmailConfig: vi.fn() }));
vi.mock("./org-email-config", () => ({ getOrgEmailConfig }));

import { EmailSendError, isTransactionalEmailConfigured, sendAppEmail } from "./email-sender";

const ORIGINAL_ENV = { ...process.env };

function setEnv(overrides: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

const ORG_CONFIG = {
  apiKey: "re_perorg_key",
  from: "Acme <team@acme.example>",
  provider: "resend",
};

beforeEach(() => {
  getOrgEmailConfig.mockReset();
  getOrgEmailConfig.mockResolvedValue(null); // default: org has NO usable per-org config
  setEnv({
    RESEND_API_KEY: "re_test_key",
    EMAIL_FROM: "Cosmos <invites@example.com>",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("isTransactionalEmailConfigured", () => {
  it("is true when both RESEND_API_KEY and EMAIL_FROM are set (no orgId)", async () => {
    expect(await isTransactionalEmailConfigured()).toBe(true);
  });

  it("is false when RESEND_API_KEY is missing (no orgId)", async () => {
    setEnv({ RESEND_API_KEY: undefined });
    expect(await isTransactionalEmailConfigured()).toBe(false);
  });

  it("is false when EMAIL_FROM is missing (no orgId)", async () => {
    setEnv({ EMAIL_FROM: undefined });
    expect(await isTransactionalEmailConfigured()).toBe(false);
  });

  it("is false when neither env is set and no orgId is given", async () => {
    setEnv({ RESEND_API_KEY: undefined, EMAIL_FROM: undefined });
    expect(await isTransactionalEmailConfigured()).toBe(false);
  });

  it("is true when a PER-ORG config exists even though env is unset", async () => {
    setEnv({ RESEND_API_KEY: undefined, EMAIL_FROM: undefined });
    getOrgEmailConfig.mockResolvedValue(ORG_CONFIG);

    expect(await isTransactionalEmailConfigured("org-1")).toBe(true);
    expect(getOrgEmailConfig).toHaveBeenCalledWith("org-1");
  });

  it("falls back to env when an orgId is given but the org has no usable config", async () => {
    getOrgEmailConfig.mockResolvedValue(null);
    expect(await isTransactionalEmailConfigured("org-1")).toBe(true); // env still set
  });
});

describe("sendAppEmail — config resolution precedence", () => {
  function okFetch() {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ id: "email_123" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("uses the PER-ORG sealed key + From when the org has a usable config (env ignored)", async () => {
    getOrgEmailConfig.mockResolvedValue(ORG_CONFIG);
    const fetchMock = okFetch();

    await sendAppEmail({
      to: "invitee@example.com",
      subject: "subj",
      text: "t",
      html: "<p>h</p>",
      orgId: "org-1",
    });

    expect(getOrgEmailConfig).toHaveBeenCalledWith("org-1");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_perorg_key");
    expect(JSON.parse(init.body as string)).toMatchObject({
      from: "Acme <team@acme.example>",
      to: "invitee@example.com",
    });
  });

  it("falls back to the ENV key + From when an orgId is given but there is no per-org config", async () => {
    getOrgEmailConfig.mockResolvedValue(null);
    const fetchMock = okFetch();

    await sendAppEmail({
      to: "invitee@example.com",
      subject: "subj",
      text: "t",
      html: "<p>h</p>",
      orgId: "org-1",
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");
    expect(JSON.parse(init.body as string)).toMatchObject({
      from: "Cosmos <invites@example.com>",
    });
  });

  it("uses the ENV key + From when no orgId is given, and never consults the per-org lookup", async () => {
    const fetchMock = okFetch();

    await sendAppEmail({
      to: "invitee@example.com",
      subject: "You're invited",
      text: "plain text body",
      html: "<p>html body</p>",
      replyTo: "inviter@example.com",
    });

    expect(getOrgEmailConfig).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");
    expect(JSON.parse(init.body as string)).toEqual({
      from: "Cosmos <invites@example.com>",
      to: "invitee@example.com",
      subject: "You're invited",
      text: "plain text body",
      html: "<p>html body</p>",
      reply_to: "inviter@example.com",
    });
  });

  it("omits reply_to entirely when not given", async () => {
    const fetchMock = okFetch();

    await sendAppEmail({ to: "invitee@example.com", subject: "subj", text: "text", html: "<p>html</p>" });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).not.toHaveProperty("reply_to");
  });
});

describe("sendAppEmail — failure contracts", () => {
  it("throws an Error including the HTTP status and response body text on a non-2xx response", async () => {
    const fetchMock = vi.fn(async () => new Response("invalid `from` address", { status: 422 }));
    vi.stubGlobal("fetch", fetchMock);

    let caught: unknown;
    try {
      await sendAppEmail({ to: "x@example.com", subject: "s", text: "t", html: "<p>h</p>" });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("422");
    expect((caught as Error).message).toContain("invalid `from` address");
  });

  it("throws a clear not-configured error and never calls fetch when RESEND_API_KEY is unset (no orgId)", async () => {
    setEnv({ RESEND_API_KEY: undefined });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      sendAppEmail({ to: "x@example.com", subject: "s", text: "t", html: "<p>h</p>" }),
    ).rejects.toThrow("transactional email not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws a clear not-configured error and never calls fetch when EMAIL_FROM is unset (no orgId)", async () => {
    setEnv({ EMAIL_FROM: undefined });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      sendAppEmail({ to: "x@example.com", subject: "s", text: "t", html: "<p>h</p>" }),
    ).rejects.toThrow("transactional email not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws not-configured when an orgId has no per-org config AND env is unset", async () => {
    setEnv({ RESEND_API_KEY: undefined, EMAIL_FROM: undefined });
    getOrgEmailConfig.mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      sendAppEmail({ to: "x@example.com", subject: "s", text: "t", html: "<p>h</p>", orgId: "org-1" }),
    ).rejects.toThrow("transactional email not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// The options notification email sends with: an exact sender (no lookup, no
// env), an idempotency key, email headers, a timeout, and a typed error whose
// stored fields never carry the provider's body.
describe("sendAppEmail — notification email options", () => {
  const base = { to: "dana@example.com", subject: "s", text: "t", html: "<p>h</p>" };
  const exact = { apiKey: "re_exact", from: "Acme <n@acme.example>" };

  it("with orgConfig: no lookup, never the env, the key as a header and the email headers in the body", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await sendAppEmail({
      ...base, orgId: "org-1", orgConfig: exact, idempotencyKey: "row-1.0",
      emailHeaders: { "List-Unsubscribe": "<https://x.example/u>" },
    });
    expect(getOrgEmailConfig).not.toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_exact");
    expect(headers["Idempotency-Key"]).toBe("row-1.0");
    const body = JSON.parse(init.body as string);
    expect(body.from).toBe(exact.from);
    expect(body.headers).toEqual({ "List-Unsubscribe": "<https://x.example/u>" });
    expect(JSON.stringify(body)).not.toContain("Idempotency");
  });

  it("with an empty orgConfig: refuses, and never falls back to the env", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(sendAppEmail({ ...base, orgConfig: { apiKey: "", from: "" } })).rejects.toMatchObject({ code: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses email headers that aren't list or X- headers, or that break a line", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await expect(sendAppEmail({ ...base, orgConfig: exact, emailHeaders: { Bcc: "x@example.com" } })).rejects.toThrow(/not allowed/);
    await expect(sendAppEmail({ ...base, orgConfig: exact, emailHeaders: { "X-A": "a\r\nBcc: x@example.com" } })).rejects.toThrow(/line break/);
  });

  it("cuts a request that never answers at the timeout, and tells it apart from an abort", async () => {
    const hang = vi.fn((_u: string, init: RequestInit) =>
      new Promise<Response>((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    vi.stubGlobal("fetch", hang);
    await expect(sendAppEmail({ ...base, orgConfig: exact, timeoutMs: 20 })).rejects.toMatchObject({ code: "timeout", status: 0 });
    const ac = new AbortController();
    const p = sendAppEmail({ ...base, orgConfig: exact, timeoutMs: 5_000, signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: "aborted" });
  });

  it("maps status, Retry-After and the provider's error name; the body stays only in message", async () => {
    const body = JSON.stringify({ statusCode: 429, name: "daily_quota_exceeded", message: "secret-person@example.com was over" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 429, headers: { "retry-after": "7" } })));
    const err = (await sendAppEmail({ ...base, orgConfig: exact }).catch((e) => e)) as EmailSendError;
    expect(err).toBeInstanceOf(EmailSendError);
    expect(err).toMatchObject({ status: 429, code: "http", providerCode: "daily_quota_exceeded", retryAfterMs: 7000 });
    expect(err.message).toContain("secret-person@example.com"); // the owner's "Send test" shows it
    expect(JSON.stringify([err.status, err.code, err.providerCode])).not.toContain("secret-person");

    for (const name of ["monthly_quota_exceeded", "concurrent_idempotent_requests", "invalid_idempotent_request", "rate_limit_exceeded"]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ name }), { status: 409 })));
      expect(await sendAppEmail({ ...base, orgConfig: exact }).catch((e) => e)).toMatchObject({ providerCode: name });
    }
    // An unknown name, or a name that carries text, is never stored.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ name: "dana@example.com" }), { status: 400 })));
    expect(await sendAppEmail({ ...base, orgConfig: exact }).catch((e) => e)).toMatchObject({ providerCode: null, status: 400 });
  });

  it("a network failure is its own code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    expect(await sendAppEmail({ ...base, orgConfig: exact }).catch((e) => e)).toMatchObject({ code: "network", status: 0 });
  });
});
