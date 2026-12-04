// @vitest-environment node
//
// fetch_url (Cosmo's tool) fetches a URL a chat message chose, from inside the
// network Cosmos runs in. It must not reach an address there: not one written
// into the URL in any spelling, and not one a public-looking name resolves to.
// It sends through the same checked, pinned path as a webhook delivery.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({ allowLoopback: false, names: new Map<string, string>() }));

// Names resolve without real DNS: `intranet.example` and `public.example`
// stand for a public-looking name whose answer is an address in here.
vi.mock("node:dns", async (orig) => {
  const real = await orig<typeof import("node:dns")>();
  const lookup = async (host: string, opts: unknown) => {
    const ip = h.names.get(host);
    if (ip) return [{ address: ip, family: ip.includes(":") ? 6 : 4 }];
    return real.promises.lookup(host, opts as never);
  };
  const promises = { ...real.promises, lookup };
  return { ...real, promises, default: { ...real, promises } };
});

// Only the positive controls let the loopback address count as public, so a
// test server can stand in for a page on the internet.
vi.mock("@/lib/security/public-address", async (orig) => {
  const real = await orig<typeof import("@/lib/security/public-address")>();
  const loopback = (ip: string) => h.allowLoopback && (ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1");
  return {
    ...real,
    isPublicAddress: (ip: string) => loopback(ip) || real.isPublicAddress(ip),
    isAllowedOutboundAddress: (ip: string, policy?: { allowOperatorPrivate?: boolean }) =>
      loopback(ip) || real.isAllowedOutboundAddress(ip, policy),
  };
});

import { fetchUrl, userTypedUrls } from "./utility";
import type { ToolContext } from "./_ctx";

const ctx = {} as ToolContext;
// The address checks are the same for both tools; run them on the found-link path,
// which has no typed-link check in front of them.
const FOUND = { userTypedOnly: false };
let server: http.Server;
let port = 0;
const seen: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(req.url ?? "");
    if (req.url === "/redirect") res.writeHead(302, { Location: "http://127.0.0.1/" }).end();
    else res.writeHead(200, { "Content-Type": "text/html" }).end("<p>Hello <b>page</b></p>");
  });
  // Dual stack, so an IPv4-mapped or IPv6 loopback literal reaches it too.
  await new Promise<void>((r) => server.listen({ port: 0, host: "::", ipv6Only: false }, r));
  port = (server.address() as AddressInfo).port;
  h.names.set("intranet.example", "127.0.0.1");
  h.names.set("public.example", "127.0.0.1");
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  h.allowLoopback = false;
  seen.length = 0;
});

describe("fetch_url refuses an address inside the network", () => {
  it.each([
    ["an IPv4-mapped loopback literal", () => `http://[::ffff:127.0.0.1]:${port}/secret`],
    ["the IPv6 loopback literal", () => `http://[::1]:${port}/secret`],
    ["a name that resolves to loopback", () => `http://intranet.example:${port}/secret`],
  ])("%s: refused, and nothing is sent", async (_what, url) => {
    const r = (await fetchUrl({ url: url() }, ctx, FOUND)) as { error?: string; text?: string };
    expect(r.error).toBeTruthy();
    expect(r.text).toBeUndefined();
    expect(seen).toEqual([]);
  });
});

describe("fetch_url still fetches a public page (positive control)", () => {
  it("returns the page as text", async () => {
    h.allowLoopback = true;
    const r = (await fetchUrl({ url: `http://public.example:${port}/page` }, ctx, FOUND)) as { status?: number; text?: string; contentType?: string };
    expect(r).toMatchObject({ status: 200, text: "Hello page", contentType: "text/html" });
    expect(seen).toEqual(["/page"]);
  });

  it("doesn't follow a redirect, and names where it goes so the model can ask for it", async () => {
    h.allowLoopback = true;
    const r = (await fetchUrl({ url: `http://public.example:${port}/redirect` }, ctx, FOUND)) as { error?: string };
    expect(r.error).toMatch(/redirect/i);
    expect(r.error).toContain("to http://127.0.0.1/");
    expect(r.error).toContain("fetch_found_url");
    expect(seen).toEqual(["/redirect"]);
  });
});

describe("fetch_url opens only a link the user typed", () => {
  const page = () => `http://public.example:${port}/page`;

  it("a link in the user's own message is fetched", async () => {
    h.allowLoopback = true;
    const r = (await fetchUrl({ url: page() }, { ...ctx, userTexts: [`please read ${page()}.`] })) as { status?: number };
    expect(r.status).toBe(200);
    expect(seen).toEqual(["/page"]);
  });

  it("a link not in the user's text is refused before anything is sent", async () => {
    h.allowLoopback = true;
    for (const userTexts of [undefined, [], ["summarize the docs"], [`see ${page()}?secret=1`]]) {
      const r = (await fetchUrl({ url: page() }, { ...ctx, userTexts })) as { error?: string };
      expect(r.error, JSON.stringify(userTexts)).toMatch(/isn't in the user's own message/);
    }
    expect(seen).toEqual([]);
  });

  it("a link that only an assistant message held is refused (only user texts count)", async () => {
    h.allowLoopback = true;
    // The route passes only USER-role rows; the assistant's text never reaches userTexts.
    const r = (await fetchUrl({ url: page() }, { ...ctx, userTexts: ["what's on that page you mentioned?"] })) as { error?: string };
    expect(r.error).toMatch(/fetch_found_url/);
    expect(seen).toEqual([]);
  });

  it("a query string the user didn't type is refused (the address can carry data out)", async () => {
    h.allowLoopback = true;
    const r = (await fetchUrl({ url: `${page()}?d=stolen` }, { ...ctx, userTexts: [page()] })) as { error?: string };
    expect(r.error).toMatch(/isn't in the user's own message/);
    expect(seen).toEqual([]);
  });
});

describe("userTypedUrls", () => {
  it("normalizes spelling, accepts a bare domain for http and https, trims trailing punctuation", () => {
    const urls = userTypedUrls(["Look at HTTPS://Example.com/A?b=1#frag, and acme.org/docs."]);
    expect(urls.has("https://example.com/A?b=1")).toBe(true);
    expect(urls.has("https://acme.org/docs")).toBe(true);
    expect(urls.has("http://acme.org/docs")).toBe(true);
  });

  it("a prefix of a typed URL is not a typed URL", () => {
    const urls = userTypedUrls(["https://example.com/reports/2026"]);
    expect(urls.has("https://example.com/")).toBe(false);
    expect(urls.has("https://example.co/")).toBe(false);
  });

  it("an email address is not a link", () => {
    expect(userTypedUrls(["mail bob@acme.org"]).has("https://acme.org/")).toBe(false);
  });
});
