import { Suspense } from "react";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { SlotPageContent } from "./slot-page-content";

type PageParams = { params: Promise<{ orgSlug: string; projectKey: string; slot: string }> };

// unstable_instant stays off project-wide (see (dashboard)/[orgSlug]/page.tsx).

/**
 * Team layout (USMCPO-58): a slot tab with no board the viewer can see. Params
 * and auth are read behind the Suspense boundary.
 */
export default function SlotPage({ params }: PageParams) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SlotPageContent params={params} />
    </Suspense>
  );
}
