import { redirect } from "next/navigation";

type PageParams = {
  params: Promise<{ orgSlug: string; projectKey: string }>;
};

/**
 * `/slot` has no index UI: slot pages live at `/slot/[slot]` (Team layout).
 * Without this route the "Slot" breadcrumb and its prefetch hit a 404, as
 * `/boards` did before BUG-65. Redirect to the project page, which lands on
 * the project's default tab.
 */
export default async function SlotIndexPage({ params }: PageParams) {
  const { orgSlug, projectKey } = await params;
  // Encode: Next decodes `%2F` in params, so a raw `/%2Fevil.com/…` slug
  // would make the target `//evil.com/…`, another host.
  redirect(`/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectKey)}`);
}
