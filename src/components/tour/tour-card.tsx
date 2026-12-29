"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { X, ArrowLeft, ArrowRight, Sparkles, MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useDrawers } from "@/components/drawers/drawer-provider";
import { useDrawerShownWidth } from "@/components/drawers/drawer-shown-width";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import { useTour } from "./tour-provider";
import { usePermissions } from "@/components/providers/permissions-provider";
import { Permission } from "@/lib/rbac/permissions";
import { useAnchor, scrollAnchorIntoView } from "./use-anchor";
import { TourAsk } from "./tour-ask";
import { TourFeedback } from "./tour-feedback";
import { useAskThreads, EMPTY_THREAD } from "./ask-threads";
import { useTourMarks } from "./use-tour-marks";
import { toast } from "sonner";

const CARD_W = 380;
const GAP = 16;

/**
 * The walkthrough, as a card over the real product.
 *
 * Deliberately not a modal: the point is that somebody reads the step and then
 * looks at their own data underneath it, so the page stays usable throughout.
 *
 * When a step names an anchor the card moves beside that element and rings it;
 * otherwise it parks bottom-right. Asking and feeding back happen IN the card,
 * because the drawer they used to open covered the very thing being pointed at.
 */
export function TourCard({ orgId, orgSlug }: { orgId: string; orgSlug: string }) {
  const { tour } = useTour();
  // Mounted only while a walkthrough is open, so what it holds — the questions
  // asked in it — goes when the card does.
  return tour ? <OpenTourCard key={tour.id} orgId={orgId} orgSlug={orgSlug} /> : null;
}

function OpenTourCard({ orgId, orgSlug }: { orgId: string; orgSlug: string }) {
  const { tour, index, next, back, stop, start, goTo } = useTour();
  const { isShown, width } = useDrawers();
  const drawerShownWidth = useDrawerShownWidth();
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const router = useRouter();
  const pathname = usePathname();
  const [panel, setPanel] = useState<"none" | "ask" | "feedback">("none");
  const { can } = usePermissions();
  const canAsk = can(Permission.CHAT_USE);

  const step = tour ? tour.steps[index] : null;
  const target = step?.href ? `/${orgSlug}${step.href}` : null;
  const box = useAnchor(step?.anchor);
  // Questions asked in this card, per step, gone when the card closes.
  const asks = useAskThreads(orgId);
  // Which steps this reader left feedback or a question on, for the step picker.
  const marks = useTourMarks(orgId, tour?.id ?? "");

  // Only when they are not already there: re-pushing the same route every
  // render would fight their scrolling and make the page feel possessed.
  useEffect(() => {
    if (!target || pathname === target) return;
    router.push(target);
  }, [target, pathname, router]);

  // Bring the anchored element into view once the step lands.
  //
  // Started immediately and cancelled on the way out, because the helper waits
  // for the element itself: a step that changes page has nothing to scroll to
  // for several seconds, and the fixed delay this used to have expired long
  // before the new route had rendered.
  useEffect(() => {
    if (!step?.anchor) return;
    return scrollAnchorIntoView(step.anchor);
  }, [step?.anchor, index]);

  if (!tour || !step) return null;

  // Collapsing the panels belongs to the navigation itself: a half-typed
  // question about the previous step is not a question about this one. Done
  // here rather than in an effect watching the index, which would be a
  // cascading render for something already known at the click.
  const goNext = () => {
    setPanel("none");
    next();
  };
  const goBack = () => {
    setPanel("none");
    back();
  };

  // Closing part-way is easy to do by accident and was hard to undo: the way
  // back was a menu the reader may never have noticed. So closing says where it
  // went and offers to pick up at the same step.
  const close = () => {
    // The step it was on, not the saved progress: that is only written on
    // Next/Back, so a walkthrough opened at a step and closed there would
    // otherwise resume from the start.
    const closed = tour;
    const at = index;
    stop();
    toast("Walkthrough closed", {
      description: "Reopen it any time from Walkthroughs in the top bar.",
      action: { label: "Resume", onClick: () => start(closed, at) },
    });
  };

  const askKey = `${tour.id}:${step.id}`;
  const thread = asks.threads[askKey] ?? EMPTY_THREAD;

  // What the drawer takes at the right edge. Desktop: what it covers (its
  // shown width, narrowed to fit the window, or the side tab's rail when
  // minimized). Phones: its width when shown (they overlay a small tab
  // instead when minimized).
  const drawerInset = isDesktop ? drawerShownWidth : isShown ? width : 0;
  const isLast = index === tour.steps.length - 1;

  // Beside the anchor when there is room to its right, otherwise to its left,
  // otherwise back to the corner. Clamped so the card is never half off-screen.
  let pos: { top?: number; left?: number; right?: number; bottom?: number };
  if (box) {
    const spaceRight = window.innerWidth - drawerInset - (box.left + box.width) - GAP;
    const left =
      spaceRight >= CARD_W
        ? box.left + box.width + GAP
        : Math.max(GAP, box.left - CARD_W - GAP);
    pos = {
      top: Math.max(GAP, Math.min(box.top, window.innerHeight - 320)),
      left: Math.min(left, window.innerWidth - drawerInset - CARD_W - GAP),
    };
  } else {
    pos = { bottom: 80, right: drawerInset + GAP };
  }

  return (
    <>
      {box && (
        <div
          aria-hidden="true"
          // z-[85]: see the card below. The ring sits just under it so the card
          // always wins if they overlap, and it is pointer-events-none, so
          // being high in the stack costs nothing.
          className="pointer-events-none fixed z-[85] rounded-md ring-2 ring-[var(--text)] ring-offset-2 ring-offset-[var(--bg)] transition-all motion-reduce:transition-none"
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
        />
      )}

      <div
        role="complementary"
        aria-label={`${tour.name} walkthrough, step ${index + 1} of ${tour.steps.length}`}
        style={{ ...pos, width: `min(${CARD_W}px, calc(100vw - 2rem))` }}
        className={cn(
          // z-[90] puts the walkthrough ABOVE every overlay in the app. The
          // ladder it has to clear: dialogs, sheets, dropdowns and tooltips at
          // z-50, the notes mention picker at 60, and two plugin overlays at 70
          // and 80. It stays under the skip link at 100, which must always win.
          //
          // It used to be z-40, i.e. under all of them. That is not a cosmetic
          // ordering choice: the card is the only way to advance or leave the
          // walkthrough, so anything that opened on top of it stranded the
          // reader with no visible control. The changelog dialog does exactly
          // that on first load after a release -- which is when a walkthrough
          // is most likely to be running.
          "fixed z-[90] rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg",
          "transition-all motion-reduce:transition-none",
        )}
      >
        <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
          <div className="min-w-0">
            {/*
              The step number is also the way to jump. A sixty-step walkthrough
              picked up again after a new session should not take fifty clicks
              of Next to get back to where somebody was, or to the steps they
              commented on, which the list marks.
            */}
            <label className="flex items-center gap-1 text-[0.65rem] uppercase tracking-wider text-[var(--text-muted)]">
              <span className="truncate">{tour.name} ·</span>
              <select
                aria-label="Go to step"
                value={index}
                onChange={(e) => {
                  setPanel("none");
                  goTo(Number(e.target.value));
                }}
                className="max-w-[9rem] cursor-pointer rounded border-none bg-transparent p-0 text-[0.65rem] uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                {tour.steps.map((s, i) => (
                  <option key={s.id} value={i}>
                    {(i === index ? `${i + 1} of ${tour.steps.length}` : `${i + 1}. ${s.title}`) +
                      (marks.feedback.has(s.id) ? " · your feedback" : "") +
                      (marks.asked.has(s.id) ? " · you asked" : "")}
                  </option>
                ))}
              </select>
            </label>
            <p className="truncate text-sm font-semibold">{step.title}</p>
          </div>
          <Button variant="ghost" size="icon-xs" onClick={close} aria-label="Close the walkthrough">
            <X className="size-3.5" />
          </Button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto px-4 py-3">
          <p className="mb-2 text-sm text-[var(--text-muted)]">{step.blurb}</p>
          <p className="rounded border-l-2 border-[var(--text)] bg-[var(--primary-tint)] px-3 py-2 text-sm">
            {step.look}
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            {/* Offered only to somebody the assistant will actually answer. The
                endpoint requires CHAT_USE, which VIEWER does not hold — and a
                demo pass is a VIEWER by default, so without this the headline
                feature fails for exactly the reader it was built to impress. */}
            {canAsk && (
              <Button
                variant={panel === "ask" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setPanel((p) => (p === "ask" ? "none" : "ask"))}
              >
                <Sparkles className="mr-1 size-3.5" />
                Ask about this
              </Button>
            )}
            <Button
              variant={panel === "feedback" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setPanel((p) => (p === "feedback" ? "none" : "feedback"))}
            >
              <MessageSquarePlus className="mr-1 size-3.5" />
              Feedback
            </Button>
          </div>

          {panel === "ask" && canAsk && (
            <TourAsk
              orgId={orgId}
              step={step}
              tourName={tour.name}
              thread={thread}
              onThread={(fn) => {
                asks.update(askKey, fn);
                marks.markAsked(step.id);
              }}
              onReset={() => asks.reset(askKey, thread.conversationId)}
            />
          )}
          {panel === "feedback" && (
            <TourFeedback
              orgId={orgId}
              step={step}
              tourName={tour.name}
              tourId={tour.id}
              onSent={marks.feedbackSent}
            />
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-2.5">
          <Button variant="ghost" size="sm" onClick={goBack} disabled={index === 0}>
            <ArrowLeft className="mr-1 size-3.5" />
            Back
          </Button>
          {/*
            One continuous bar rather than one dash per step. A dash each was
            fine at five or six steps and silently broke the card at sixty: 60
            dashes at w-4 plus gap-1 is about 1,200px of track inside a ~370px
            card, and with nothing to stop it growing it pushed Next clean off
            the edge. The tour still worked; there was simply no way to advance
            it. flex-1 with min-w-0 is what keeps that from ever recurring --
            the track now yields to Back and Next instead of crowding them out,
            at any length. Exact position stays legible from the "N of M" in
            the header, which is where a number belongs anyway.
          */}
          <div
            className="mx-2 h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--border)]"
            aria-hidden="true"
          >
            <div
              className="h-full rounded-full bg-[var(--text)] transition-[width] duration-200"
              style={{ width: `${((index + 1) / tour.steps.length) * 100}%` }}
            />
          </div>
          {isLast ? (
            <Button size="sm" onClick={stop}>Done</Button>
          ) : (
            <Button size="sm" onClick={goNext}>
              Next
              <ArrowRight className="ml-1 size-3.5" />
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
