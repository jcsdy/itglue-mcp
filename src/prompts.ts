/** Ready-made prompts that clients can offer, each for one organization. */
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

const org = z.string().min(1).describe("Organization name");
const ask = (...lines: string[]) => ({
  messages: [{ role: "user" as const, content: { type: "text" as const, text: lines.join("\n") } }]
});

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "documentation-check",
    {
      title: "Documentation Check",
      description: "Find gaps in an organization's documentation",
      argsSchema: z.object({ org_name: org })
    },
    ({ org_name }) =>
      ask(
        `Check how complete the IT Glue documentation is for ${org_name}.`,
        "",
        "1. Find the organization's ID, then list its configurations, documents, flexible assets and password entries.",
        "2. Check for: network diagram, server and device inventory, key credentials (as entries, not values), backup and recovery, business continuity, onboarding and offboarding.",
        "3. Note important systems that no document mentions.",
        "",
        "Give me a table of what is and isn't documented, then the gaps in the order I should fill them."
      )
  );

  server.registerPrompt(
    "runbook-check",
    {
      title: "Runbook Check",
      description: "Find systems that have no runbook",
      argsSchema: z.object({ org_name: org, system_name: z.string().optional().describe("Only this system or service") })
    },
    ({ org_name, system_name }) =>
      ask(
        `Find systems without a runbook in IT Glue for ${org_name}${system_name ? `, looking only at ${system_name}` : ""}.`,
        "",
        "A runbook is a document on how to operate, troubleshoot or recover a system.",
        "",
        "1. Find the organization's ID and list its configurations.",
        "2. Search its documents for runbooks, procedures, guides, how-tos and SOPs, and match them to systems.",
        "3. Note runbooks that haven't been updated in over a year.",
        "",
        "Give me the systems with no runbook, servers and network devices first, and say which to write first."
      )
  );

  server.registerPrompt(
    "password-age-check",
    {
      title: "Password Age Check",
      description: "Find passwords that haven't changed in 90 days or more",
      argsSchema: z.object({ org_name: org })
    },
    ({ org_name }) =>
      ask(
        `Find passwords in IT Glue for ${org_name} that haven't changed in 90 days or more.`,
        "",
        "1. Find the organization's ID and search all of its password entries, page by page.",
        "2. Use the date each password last changed. If an entry only has a general updated date, say so.",
        "3. Group them: 90 to 180 days, 180 to 365 days, over a year, and no date.",
        "",
        "List admin, service account, domain and firewall entries first. Don't fetch or show any password values."
      )
  );
}
