import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";
import { LinearImportBody, LinearImportReport } from "@/lib/openapi/schemas/linear-import";

export const importLinear = defineRoute({
  method: "post",
  path: "/orgs/{orgId}/import/linear",
  operationId: "importLinear",
  summary: "Import a Linear team",
  description:
    "Copies a Linear team into a project of its own, keeping numbers, dates, authors, comments and relations. Run again, it " +
    "brings over what changed in Linear and leaves alone what changed in Cosmos. Org owners and admins only, because it " +
    "writes under other people's names.",
  tags: ["Import"],
  stability: "internal",
  scopes: ["items:write"],
  request: { params: z.object({ orgId: Uuid }), body: LinearImportBody },
  responses: { 200: LinearImportReport },
  errors: [400, 401, 403, 404, 409],
});
