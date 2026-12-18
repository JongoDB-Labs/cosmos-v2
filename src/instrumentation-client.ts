import { noteNavigationStart } from "@/lib/nav/pending-navigation";

/**
 * Next calls this when an App Router navigation starts: Link clicks,
 * router.push/replace and most Back/Forward (not to entries that a plain
 * #anchor link made, which Next ignores).
 */
export function onRouterTransitionStart(url: string): void {
  noteNavigationStart(url);
}
