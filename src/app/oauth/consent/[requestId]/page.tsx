import { Suspense } from "react";
import { redirect } from "next/navigation";
import { RuntimeBrandMarker } from "@/components/brand/runtime-brand-marker";
import { ConsentForm } from "@/components/oauth/consent-form";
import { QueryProvider } from "@/components/providers/query-provider";
import { ConsentFrame } from "@/components/oauth/consent-frame";
import { getCurrentUser } from "@/lib/auth/session";
import { consentOrgs, describeRequest, loadRequest } from "@/lib/auth/oauth/consent.server";

export const metadata = { title: "Connect an app" };

type Params = Promise<{ requestId: string }>;

/**
 * "Connect <app> to Cosmos?" The proxy sends a signed-out visitor to sign in
 * and back here; the short address is why the request lives in the database.
 */
export default function ConsentPage({ params }: { params: Params }) {
  return (
    <>
      <ConsentFrame>
        <Suspense fallback={<p className="text-sm text-[var(--text-muted)]">Loading…</p>}>
          <Consent params={params} />
        </Suspense>
      </ConsentFrame>
      <RuntimeBrandMarker />
    </>
  );
}

async function Consent({ params }: { params: Params }) {
  const { requestId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/oauth/consent/${requestId}`)}`);
  const request = await loadRequest(requestId);
  if (!request) {
    return (
      <>
        <h1 className="text-lg font-semibold">This request has expired</h1>
        <p className="mt-2 text-sm text-[var(--text-muted)]">Go back to the app and connect it again.</p>
      </>
    );
  }
  return (
    <QueryProvider>
      <ConsentForm request={describeRequest(request)} orgs={await consentOrgs(user, request)} signedInAs={user.email} />
    </QueryProvider>
  );
}
