import type { ToolDefinition } from "../tools";

export const utilityTools: ToolDefinition[] = [
  {
    name: "fetch_url",
    description:
      "Fetch a public http(s) URL THAT THE USER TYPED in their own message, and return its text content (HTML is stripped to text). " +
      "Any other link (one you found in a page, a tool result or a redirect) needs fetch_found_url, which asks the user first. " +
      "Refuses localhost / private IPs / non-http(s). Redirects are NOT followed: the refusal names where it goes.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The public http(s) URL, exactly as the user typed it" },
      },
      required: ["url"],
    },
  },
  {
    name: "fetch_found_url",
    // A link the user didn't type could carry data out in its address: the user
    // sees the full URL and confirms before it is opened.
    confirm: true,
    confirmSingleAction: true,
    description:
      "Fetch a public http(s) URL the user did NOT type (found in a page, a tool result, or a redirect target) and return its text content. " +
      "The user must confirm the exact URL before it is opened. Refuses localhost / private IPs / non-http(s). Redirects are NOT followed.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The full public http(s) URL to fetch" },
      },
      required: ["url"],
    },
  },
];
