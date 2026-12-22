// @vitest-environment node
//
// Email notifications on a database session in America/New_York (see timezone-case.ts).
import { vi } from "vitest";

vi.hoisted(() => {
  const url = new URL(process.env.DATABASE_URL ?? "postgres://localhost/none");
  url.searchParams.set("options", "-c TimeZone=America/New_York");
  process.env.DATABASE_URL = url.toString();
  process.env.SSO_VAULT_KEY = Buffer.alloc(32, 13).toString("base64");
  delete process.env.SSO_VAULT_KEYS;
  delete process.env.SSO_VAULT_ACTIVE_KID;
  delete process.env.COSMOS_PUBLIC_URL;
});

import { timezoneCase } from "./timezone-case";

timezoneCase("America/New_York");
