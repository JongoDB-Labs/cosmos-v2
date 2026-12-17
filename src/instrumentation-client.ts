import { noteNavigationStart } from "@/lib/nav/pending-navigation";

/** Next calls this at the start of every Link click, router.push/replace and Back/Forward. */
export function onRouterTransitionStart(url: string): void {
  noteNavigationStart(url);
}
