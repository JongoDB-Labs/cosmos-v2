"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { CodeSnippet } from "@/components/ui/code-snippet";
import { clientSetups } from "@/lib/mcp/client-setup";
import { cn } from "@/lib/utils";

/** Pick an AI app, get its steps for this Cosmos. */
export function McpClientSetup({ url }: { url: string }) {
  const setups = clientSetups(url);
  const [open, setOpen] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  const onKeyDown = (e: KeyboardEvent) => {
    const last = setups.length - 1;
    const to = { ArrowRight: open === last ? 0 : open + 1, ArrowLeft: open === 0 ? last : open - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setOpen(to);
    tabs.current[to]?.focus();
  };

  return (
    <div>
      <div role="tablist" aria-label="AI app" className="flex flex-wrap gap-1" onKeyDown={onKeyDown}>
        {setups.map((s, i) => (
          <button
            key={s.key}
            ref={(el) => { tabs.current[i] = el; }}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={open === i}
            aria-controls={`${id}-panel`}
            tabIndex={open === i ? 0 : -1}
            onClick={() => setOpen(i)}
            className={cn(
              "rounded-md px-3 py-1 text-sm transition-colors",
              open === i
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--text-muted)] hover:text-[var(--text)]",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${open}`} className="mt-4 space-y-4 text-sm">
        {setups[open].steps.map((step, i) => (
          <div key={i}>
            <p>{step.text}</p>
            {step.code && <CodeSnippet code={step.code} />}
          </div>
        ))}
      </div>
    </div>
  );
}
