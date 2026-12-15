"use client";

import type { z } from "zod";
import { jsonFetch } from "@/lib/query/json-fetcher";
import type {
  BatchRowDraft,
  WorkItemBatchCapacity,
  WorkItemBatchCommitResult,
  WorkItemBatchDetail,
  WorkItemBatchParent,
  WorkItemBatchSummary,
} from "@/lib/openapi/schemas/work-item-batch";

export type BatchDetail = z.infer<typeof WorkItemBatchDetail>;
export type BatchSummary = z.infer<typeof WorkItemBatchSummary>;
export type BatchRefs = BatchDetail["refs"];
export type BatchCapacity = z.infer<typeof WorkItemBatchCapacity>;
export type BatchCommitResult = z.infer<typeof WorkItemBatchCommitResult>;
export type BatchParent = z.infer<typeof WorkItemBatchParent>;

const base = (orgId: string, projectId: string) =>
  `/api/v1/orgs/${orgId}/projects/${projectId}/work-item-batches`;

export function listPlans(orgId: string, projectId: string) {
  return jsonFetch<BatchSummary[]>(base(orgId, projectId));
}

export function createPlan(orgId: string, projectId: string) {
  return jsonFetch<BatchDetail>(base(orgId, projectId), { method: "POST", body: JSON.stringify({}) });
}

export function getPlan(orgId: string, projectId: string, batchId: string) {
  return jsonFetch<BatchDetail>(`${base(orgId, projectId)}/${batchId}`);
}

export function savePlan(
  orgId: string,
  projectId: string,
  batchId: string,
  body: { revision: number; piIntervalId: string | null; rows: BatchRowDraft[] },
) {
  return jsonFetch<BatchDetail>(`${base(orgId, projectId)}/${batchId}`, { method: "PUT", body: JSON.stringify(body) });
}

export function discardPlan(orgId: string, projectId: string, batchId: string, revision: number) {
  return jsonFetch<BatchSummary>(`${base(orgId, projectId)}/${batchId}?revision=${revision}`, { method: "DELETE" });
}

export function getCapacity(orgId: string, projectId: string, batchId: string, signal?: AbortSignal) {
  return jsonFetch<BatchCapacity>(`${base(orgId, projectId)}/${batchId}/capacity`, { signal });
}

/** Create every item of the plan, as reviewed. Safe to send twice. */
export function commitPlan(orgId: string, projectId: string, batchId: string, body: { revision: number; reviewHash: string }) {
  return jsonFetch<BatchCommitResult>(`${base(orgId, projectId)}/${batchId}/commit`, { method: "POST", body: JSON.stringify(body) });
}

/** Existing items of the project to plan under, by ticket number or title. */
export function searchParents(orgId: string, projectId: string, batchId: string, q: string, signal?: AbortSignal) {
  return jsonFetch<BatchParent[]>(`${base(orgId, projectId)}/${batchId}/parents?q=${encodeURIComponent(q)}`, { signal });
}
