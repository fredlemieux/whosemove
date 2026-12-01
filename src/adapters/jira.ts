import type { Ticket } from "../types";
import { envVar } from "./env";
import type { AdapterOptions, TicketSource } from "./types";

const DEFAULT_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";

/** Maps Jira's /search/jql response to tickets. */
export function mapIssues(json: unknown, siteUrl: string): Ticket[] {
  const issues = ((json as { issues?: unknown[] })?.issues ?? []) as any[];
  const base = siteUrl.replace(/\/$/, "");
  return issues.map((i) => ({
    key: i.key,
    title: i.fields?.summary ?? "",
    status: i.fields?.status?.name ?? "",
    statusCategory: i.fields?.status?.statusCategory?.key ?? "",
    url: `${base}/browse/${i.key}`,
  }));
}

/**
 * `jira` adapter, Jira Cloud REST API v3 with an API token.
 * Options: jql, baseUrl (else read from env), env: { baseUrl, email, token } to rename the
 * variables (defaults JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN), envFile.
 */
export function jiraAdapter(opts: AdapterOptions): TicketSource {
  const jql = typeof opts.jql === "string" ? opts.jql : DEFAULT_JQL;
  const configuredBase = typeof opts.baseUrl === "string" ? opts.baseUrl.replace(/\/$/, "") : undefined;
  return {
    browseUrl: configuredBase ? `${configuredBase}/browse` : undefined,
    async collect(ctx) {
      const base = (configuredBase ?? envVar(opts, ctx.env, "baseUrl", "JIRA_BASE_URL")).replace(/\/$/, "");
      const email = envVar(opts, ctx.env, "email", "JIRA_EMAIL");
      const token = envVar(opts, ctx.env, "token", "JIRA_API_TOKEN");
      const url = `${base}/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: "summary,status", maxResults: "100" })}`;
      const res = await fetch(url, {
        headers: { Authorization: `Basic ${btoa(`${email}:${token}`)}`, Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`Jira ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return mapIssues(await res.json(), base);
    },
  };
}
