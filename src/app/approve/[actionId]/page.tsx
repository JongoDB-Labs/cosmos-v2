import { Suspense } from "react";
import { redirect } from "next/navigation";
import { RuntimeBrandMarker } from "@/components/brand/runtime-brand-marker";
import { ApprovalCard } from "@/components/oauth/approval-card";
import { ConsentFrame } from "@/components/oauth/consent-frame";
import { getCurrentUser } from "@/lib/auth/session";
import { approvalView } from "@/lib/mcp/approvals.server";

export const metadata = { title: "Approve a change" };

type Params = Promise<{ actionId: string }>;

/** What a connected app asked to do, for the person who connected it to approve or not. */
export default function ApprovePage({ params }: { params: Params }) {
  return (
    <>
      <ConsentFrame>
        <Suspense fallback={<p className="text-sm text-[var(--text-muted)]">Loading…</p>}>
          <Approval params={params} />
        </Suspense>
      </ConsentFrame>
      <RuntimeBrandMarker />
    </>
  );
}

async function Approval({ params }: { params: Params }) {
  const { actionId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/approve/${actionId}`)}`);
  const view = await approvalView(user, actionId);
  if (!view) {
    return (
      <>
        <h1 className="text-lg font-semibold">There&apos;s nothing here for you to approve</h1>
        <p className="mt-2 text-sm text-[var(--text-muted)]">
          Only the person who connected the app can answer its requests. You&apos;re signed in as {user.email}.
        </p>
      </>
    );
  }
  return <ApprovalCard view={view} />;
}
