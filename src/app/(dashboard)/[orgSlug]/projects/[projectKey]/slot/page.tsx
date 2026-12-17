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
  // Encode, so the target stays on this site whatever form Next hands the
  // params over in.
  redirect(`/${encodeURIComponent(orgSlug)}/projects/${encodeURIComponent(projectKey)}`);
}
