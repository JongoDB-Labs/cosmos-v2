import { Suspense } from "react";
import { headers } from "next/headers";
import { RuntimeBrandMarker } from "@/components/brand/runtime-brand-marker";
import { InlineCode as Code } from "@/components/developers/inline-code";
import { CodeSnippet } from "@/components/ui/code-snippet";
import { mcpResource } from "@/lib/auth/oauth/http";
import { publicOriginFromHeaders } from "@/lib/auth/public-url";

export const metadata = { title: "Connect an AI app" };

/** The commands name this instance, so they can be pasted as they are. */
async function Setup() {
  const url = mcpResource(publicOriginFromHeaders(await headers()) ?? "https://cosmos.example.com");
  return (
    <>
      <section className="space-y-2" aria-labelledby="claude-code">
        <h2 id="claude-code" className="text-lg font-semibold">Claude Code</h2>
        <ol className="list-decimal space-y-3 pl-5">
          <li>
            Add Cosmos:
            <CodeSnippet code={`claude mcp add --transport http --scope user cosmos ${url}`} />
          </li>
          <li>
            In Claude Code, run <Code>/mcp</Code>, choose <Code>cosmos</Code>, then Authenticate. Your browser opens Cosmos. Sign in,
            choose your organization and what Claude may do, and select Connect.
          </li>
          <li>Ask it something: “List my Cosmos projects.”</li>
        </ol>
        <p>To share the connection with everyone who works in a repository, commit this as <Code>.mcp.json</Code>. Each person signs in as themselves:</p>
        <CodeSnippet code={JSON.stringify({ mcpServers: { cosmos: { type: "http", url } } }, null, 2)} />
      </section>

      <section className="space-y-2" aria-labelledby="other-apps">
        <h2 id="other-apps" className="text-lg font-semibold">Other apps</h2>
        <p>Any app that supports remote MCP servers with sign-in works. Give it this address:</p>
        <CodeSnippet code={url} />
        <p>To offer only tools that read, use <Code>{`${url}/readonly`}</Code>.</p>
      </section>

      <section className="space-y-2" aria-labelledby="api-key">
        <h2 id="api-key" className="text-lg font-semibold">Without a browser</h2>
        <p>
          Where nobody can sign in, such as a scheduled job, use an API key with the <Code>mcp</Code> scope and the scopes the job needs.
          Keep it in an environment variable, not in a file you commit:
        </p>
        <CodeSnippet code={JSON.stringify({ mcpServers: { cosmos: { type: "http", url, headers: { Authorization: "Bearer ${COSMOS_API_KEY}" } } } }, null, 2)} />
      </section>
    </>
  );
}

export default function McpGuidePage() {
  return (
    <>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Connect an AI app</h1>
        <p className="text-[var(--text-muted)]">
          Let Claude Code or another AI app read and update your work in Cosmos, over the Model Context Protocol (MCP).
        </p>
      </header>

      <section className="space-y-2" aria-labelledby="before">
        <h2 id="before" className="text-lg font-semibold">Before you start</h2>
        <p>
          A security admin turns this on once, in Settings, under Connected Apps. It is off for a new organization, and isn&apos;t available to
          government-class ones.
        </p>
      </section>

      <Suspense fallback={null}>
        <Setup />
      </Suspense>

      <section className="space-y-2" aria-labelledby="can-do">
        <h2 id="can-do" className="text-lg font-semibold">What an app can do</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>It acts as you, in one organization. It never sees or changes more than you can, or more than you allowed.</li>
          <li>It can search and read projects, work items and comments and, if you allow it, create and update them.</li>
          <li>It can&apos;t delete anything, share anything, or change who has access.</li>
          <li>Everything it changes is in the audit log, with the app&apos;s name.</li>
        </ul>
        <p>What it reads goes to the app and the AI model behind it. Don&apos;t connect an app you wouldn&apos;t show that work to.</p>
      </section>

      <section className="space-y-2" aria-labelledby="problems">
        <h2 id="problems" className="text-lg font-semibold">If something goes wrong</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li><strong>A tool is missing.</strong> You didn&apos;t allow it, or your role or your organization&apos;s agent policy doesn&apos;t. Disconnect the app and connect it again to choose differently.</li>
          <li><strong>No organization is offered.</strong> None of yours allows connected apps, or your sign-in doesn&apos;t meet its rules.</li>
          <li><strong>It stopped working.</strong> Connections end after the number of days your organization set. Connect it again.</li>
        </ul>
        <p>See or end your connections in Settings, under Connected Apps.</p>
      </section>
      <RuntimeBrandMarker />
    </>
  );
}
