// @vitest-environment jsdom
import { expect, it } from "vitest";
import { onRouterTransitionStart } from "./instrumentation-client";
import { isLeavingPage } from "@/lib/nav/pending-navigation";

it("onRouterTransitionStart marks the current page as being left", () => {
  expect(isLeavingPage(window.location.pathname)).toBe(false);
  onRouterTransitionStart("/elsewhere");
  expect(isLeavingPage(window.location.pathname)).toBe(true);
});
