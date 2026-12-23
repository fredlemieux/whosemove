import type { FeatureGraph, FeatureTicket, Ticket } from "../types";
import { envVar } from "./env";
import type { AdapterContext, AdapterOptions, FeatureSource, TicketSource } from "./types";

const DEFAULT_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
const DEFAULT_LINK_TYPE = "Blocks";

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

/** A field's value as a short label: an issue's key, an option's name or value, the first of a list. */
function label(value: unknown): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  if (v == null || v === "") return undefined;
  if (typeof v !== "object") return String(v);
  const o = v as Record<string, unknown>;
  const text = o.key ?? o.name ?? o.value;
  return typeof text === "string" ? text : undefined;
}

/**
 * Maps the issues of one feature, every page of them, to its tickets and links. Only links of `linkType` count. A
 * blocker the search didn't return comes back as an outside ticket, from what Jira says about it on the link.
 */
export function mapFeature(name: string, issues: any[], siteUrl: string, opts: { linkType: string; groupBy?: string }): FeatureGraph {
  const base = siteUrl.replace(/\/$/, "");
  const ticket = (i: any, outside: boolean): FeatureTicket => {
    const group = opts.groupBy && !outside ? label(i.fields?.[opts.groupBy]) : undefined;
    return {
      key: i.key,
      title: i.fields?.summary ?? "",
      status: i.fields?.status?.name ?? "",
      statusCategory: i.fields?.status?.statusCategory?.key ?? "",
      url: `${base}/browse/${i.key}`,
      ...(group ? { group } : {}),
      ...(outside ? { outside: true } : {}),
    };
  };
  const own = new Set(issues.map((i) => i.key));
  const outside = new Map<string, FeatureTicket>();
  const links: FeatureGraph["links"] = [];
  for (const i of issues) {
    for (const l of i.fields?.issuelinks ?? []) {
      if (String(l.type?.name ?? "").toLowerCase() !== opts.linkType.toLowerCase()) continue;
      if (l.outwardIssue) links.push({ blocker: i.key, blocked: l.outwardIssue.key });
      if (l.inwardIssue) {
        links.push({ blocker: l.inwardIssue.key, blocked: i.key });
        if (!own.has(l.inwardIssue.key)) outside.set(l.inwardIssue.key, ticket(l.inwardIssue, true));
      }
    }
  }
  return { name, tickets: [...issues.map((i) => ticket(i, false)), ...outside.values()], links };
}

/** Site URL and auth header for the configured site, from options or the environment. */
function connection(opts: AdapterOptions, configuredBase: string | undefined, ctx: AdapterContext) {
  const base = (configuredBase ?? envVar(opts, ctx.env, "baseUrl", "JIRA_BASE_URL")).replace(/\/$/, "");
  const email = envVar(opts, ctx.env, "email", "JIRA_EMAIL");
  const token = envVar(opts, ctx.env, "token", "JIRA_API_TOKEN");
  return { base, headers: { Authorization: `Basic ${btoa(`${email}:${token}`)}`, Accept: "application/json" } };
}

async function search(base: string, headers: Record<string, string>, params: Record<string, string>): Promise<any> {
  const res = await fetch(`${base}/rest/api/3/search/jql?${new URLSearchParams(params)}`, { headers });
  if (!res.ok) throw new Error(`Jira ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const baseOption = (opts: AdapterOptions) => (typeof opts.baseUrl === "string" ? opts.baseUrl.replace(/\/$/, "") : undefined);

/**
 * `jira` adapter, Jira Cloud REST API v3 with an API token.
 * Options: jql, baseUrl (else read from env), env: { baseUrl, email, token } to rename the
 * variables (defaults JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN), envFile.
 */
export function jiraAdapter(opts: AdapterOptions): TicketSource {
  const jql = typeof opts.jql === "string" ? opts.jql : DEFAULT_JQL;
  const configuredBase = baseOption(opts);
  return {
    browseUrl: configuredBase ? `${configuredBase}/browse` : undefined,
    async collect(ctx) {
      const { base, headers } = connection(opts, configuredBase, ctx);
      return mapIssues(await search(base, headers, { jql, fields: "summary,status", maxResults: "100" }), base);
    },
  };
}

/**
 * `jira` feature adapter: the issues `jql` finds, and the links between them.
 * Options: name, jql (required), linkType (the link that means "blocks", default "Blocks"), groupBy (a field to
 * colour tickets by, e.g. "parent"), and the same connection options as the tickets adapter.
 */
export function jiraFeature(opts: AdapterOptions): FeatureSource {
  if (typeof opts.jql !== "string" || !opts.jql.trim()) throw new Error(`a jira feature needs a "jql" query`);
  const jql = opts.jql;
  const name = String(opts.name);
  const linkType = typeof opts.linkType === "string" ? opts.linkType : DEFAULT_LINK_TYPE;
  const groupBy = typeof opts.groupBy === "string" ? opts.groupBy : undefined;
  const fields = ["summary", "status", "issuelinks", ...(groupBy ? [groupBy] : [])].join(",");
  const configuredBase = baseOption(opts);
  return {
    async collect(ctx) {
      const { base, headers } = connection(opts, configuredBase, ctx);
      const issues: any[] = [];
      let nextPageToken: string | undefined;
      do {
        const page = await search(base, headers, { jql, fields, maxResults: "100", ...(nextPageToken ? { nextPageToken } : {}) });
        issues.push(...(page.issues ?? []));
        nextPageToken = page.isLast ? undefined : page.nextPageToken;
      } while (nextPageToken);
      return mapFeature(name, issues, base, { linkType, groupBy });
    },
  };
}
