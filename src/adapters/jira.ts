import type { FeatureGraph, FeatureTicket, Hold, Ticket } from "../types";
import { envVar } from "./env";
import type { AdapterContext, AdapterOptions, TicketSource } from "./types";

const DEFAULT_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
const DEFAULT_LINK_TYPE = "Blocks";
const SIZE_FIELD_NAME = "story points";
const FLAGGED_FIELD_NAME = "flagged";
/** How many issues' comments are read at once, to find why each flagged ticket is held. */
const COMMENT_READS_AT_ONCE = 4;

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

/** The ids of the fields a feature reads beyond the standard ones: its size, and Jira's Flagged. */
export interface FeatureFields {
  size?: string;
  flagged?: string;
}

/** Finds those fields in /rest/api/3/field: the size is `sizeField` when given, else the field named "Story Points". */
export function featureFields(fields: { id: string; name: string }[], sizeField?: string): FeatureFields {
  const named = (name: string) => fields.find((f) => f.name?.toLowerCase() === name)?.id;
  return { size: sizeField ?? named(SIZE_FIELD_NAME), flagged: named(FLAGGED_FIELD_NAME) };
}

type AdfNode = { type?: string; text?: string; attrs?: { text?: string; shortName?: string; url?: string }; content?: unknown[] };

/** Nodes that start a line of their own, as opposed to running on inside one. */
const BLOCKS = new Set(["paragraph", "heading", "listItem", "bulletList", "orderedList", "blockquote", "codeBlock", "panel"]);
const isBlock = (node: unknown) => BLOCKS.has((node as AdfNode | null)?.type ?? "");

/**
 * A comment body's text: Atlassian Document Format (each block on its own line, a mention as its name, an emoji as
 * its short name, e.g. ":flag_on:", a link card as its address), or plain text from older sites.
 */
function bodyText(body: unknown): string {
  if (typeof body === "string") return body;
  const node = body as AdfNode | null;
  if (!node || typeof node !== "object") return "";
  switch (node.type) {
    case "text": return node.text ?? "";
    case "hardBreak": return "\n";
    case "mention": return node.attrs?.text ?? "";
    case "emoji": return node.attrs?.shortName ?? "";
    case "inlineCard": return node.attrs?.url ?? "";
  }
  const content = node.content ?? [];
  return content.map(bodyText).join(node.type === "doc" || content.some(isBlock) ? "\n" : "");
}

/** The start of Jira's own flag comment: its flag emoji (or "(flag)" on older sites), then "Flag added" or "Flag removed". */
const FLAG_EVENT = /^\s*(?::flag_(?:on|off):|\((?:flag|flagoff)\))\s*Flag (added|removed)/;

/**
 * Why a flagged ticket is held, from Jira's own flag comments, newest first: flagging with a comment posts
 * "Flag added" followed by the reason. The latest such comment gives the reason; with none, or when it removed an
 * earlier flag (the ticket was flagged again without a comment), the reason is just "flagged".
 */
export function flagHold(comments: { id: string; body: unknown }[], browseUrl: string): Hold {
  for (const c of comments) {
    const text = bodyText(c.body);
    const event = text.match(FLAG_EVENT);
    if (!event) continue;
    if (event[1] === "removed") return { reason: "flagged" };
    const reason = text.slice(event[0].length).replace(/\s+/g, " ").trim();
    return { reason: reason || "flagged", url: `${browseUrl}?focusedCommentId=${c.id}` };
  }
  return { reason: "flagged" };
}

const isFlagged = (value: unknown) => (Array.isArray(value) ? value.length > 0 : !!value);

/** The parent's name when it's an epic (or above), not when it's the story a sub-task sits under. */
function epicOf(parent: any): string | undefined {
  if (!parent) return undefined;
  const level = parent.fields?.issuetype?.hierarchyLevel;
  if (typeof level === "number" && level < 1) return undefined;
  return parent.fields?.summary || parent.key;
}

/**
 * Maps the issues of one feature, every page of them, to its tickets and links. Only links of `linkType` count. A
 * blocker the search didn't return comes back as an outside ticket, from what Jira says about it on the link. A
 * flagged ticket is held for the reason in `holds`, or just "flagged".
 */
export function mapFeature(
  issues: any[],
  siteUrl: string,
  opts: { linkType: string; fields: FeatureFields; holds?: Map<string, Hold> },
): Omit<FeatureGraph, "name"> {
  const base = siteUrl.replace(/\/$/, "");
  const common = (i: any) => ({
    key: i.key,
    title: i.fields?.summary ?? "",
    status: i.fields?.status?.name ?? "",
    statusCategory: i.fields?.status?.statusCategory?.key ?? "",
    url: `${base}/browse/${i.key}`,
  });
  const own = (i: any): FeatureTicket => {
    const f = i.fields ?? {};
    const group = epicOf(f.parent);
    const size = opts.fields.size ? f[opts.fields.size] : undefined;
    const owner = f.assignee?.displayName;
    const flagged = opts.fields.flagged && isFlagged(f[opts.fields.flagged]);
    return {
      ...common(i),
      ...(group && { group }),
      ...(typeof size === "number" && { size }),
      ...(flagged && { holds: [opts.holds?.get(i.key) ?? { reason: "flagged" }] }),
      ...(typeof owner === "string" && owner && { owner }),
    };
  };
  const keys = new Set(issues.map((i) => i.key));
  const outside = new Map<string, FeatureTicket>();
  const links: FeatureGraph["links"] = [];
  for (const i of issues) {
    for (const l of i.fields?.issuelinks ?? []) {
      if (String(l.type?.name ?? "").toLowerCase() !== opts.linkType.toLowerCase()) continue;
      if (l.outwardIssue) links.push({ blocker: i.key, blocked: l.outwardIssue.key });
      if (l.inwardIssue) {
        links.push({ blocker: l.inwardIssue.key, blocked: i.key });
        if (!keys.has(l.inwardIssue.key)) outside.set(l.inwardIssue.key, { ...common(l.inwardIssue), outside: true });
      }
    }
  }
  return { tickets: [...issues.map(own), ...outside.values()], links };
}

/** Site URL and auth header for the configured site, from options or the environment. */
function connection(opts: AdapterOptions, configuredBase: string | undefined, ctx: AdapterContext) {
  const base = (configuredBase ?? envVar(opts, ctx.env, "baseUrl", "JIRA_BASE_URL")).replace(/\/$/, "");
  const email = envVar(opts, ctx.env, "email", "JIRA_EMAIL");
  const token = envVar(opts, ctx.env, "token", "JIRA_API_TOKEN");
  return { base, headers: { Authorization: `Basic ${btoa(`${email}:${token}`)}`, Accept: "application/json" } };
}

/** Reads one REST path. whosemove only ever reads Jira: this is the only way it calls it, and it only GETs. */
async function get(base: string, headers: Record<string, string>, path: string, params: Record<string, string> = {}): Promise<any> {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`${base}/rest/api/3/${path}${query ? `?${query}` : ""}`, { method: "GET", headers });
  if (!res.ok) throw new Error(`Jira ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Every issue a query finds, page by page. */
async function searchAll(base: string, headers: Record<string, string>, jql: string, fields: string): Promise<any[]> {
  const issues: any[] = [];
  let nextPageToken: string | undefined;
  do {
    const page = await get(base, headers, "search/jql", { jql, fields, maxResults: "100", ...(nextPageToken && { nextPageToken }) });
    issues.push(...(page.issues ?? []));
    nextPageToken = page.isLast ? undefined : page.nextPageToken;
  } while (nextPageToken);
  return issues;
}

/** Runs `fn` on every item, at most `limit` at a time, keeping their order. */
export async function mapAtMost<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * `jira` adapter, Jira Cloud REST API v3 with an API token. It only reads.
 * Options: jql, baseUrl (else read from env), env: { baseUrl, email, token } to rename the
 * variables (defaults JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN), envFile.
 * As a feature: jql (required), linkType (the link that means "blocks", default "Blocks"), and sizeField (the field
 * holding a ticket's size, default the one named "Story Points").
 */
export function jiraAdapter(opts: AdapterOptions): TicketSource {
  const jql = typeof opts.jql === "string" ? opts.jql : DEFAULT_JQL;
  const configuredBase = typeof opts.baseUrl === "string" ? opts.baseUrl.replace(/\/$/, "") : undefined;
  const sizeField = typeof opts.sizeField === "string" ? opts.sizeField : undefined;
  // The site's field ids don't change while it runs: look them up once, and again only after a lookup that failed.
  let fieldIds: Promise<FeatureFields> | undefined;
  const lookUpFields = (base: string, headers: Record<string, string>) => {
    fieldIds ??= get(base, headers, "field").then((all) => featureFields(all, sizeField)).catch((e) => {
      fieldIds = undefined;
      throw e;
    });
    return fieldIds;
  };
  return {
    browseUrl: configuredBase ? `${configuredBase}/browse` : undefined,
    async collect(ctx) {
      const { base, headers } = connection(opts, configuredBase, ctx);
      return mapIssues(await get(base, headers, "search/jql", { jql, fields: "summary,status", maxResults: "100" }), base);
    },
    async features(ctx) {
      if (typeof opts.jql !== "string" || !opts.jql.trim()) throw new Error(`a jira factory needs a "jql" query`);
      const linkType = typeof opts.linkType === "string" ? opts.linkType : DEFAULT_LINK_TYPE;
      const { base, headers } = connection(opts, configuredBase, ctx);
      const fields = await lookUpFields(base, headers);
      const asked = ["summary", "status", "issuelinks", "parent", "assignee", fields.size, fields.flagged].filter(Boolean).join(",");
      const issues = await searchAll(base, headers, opts.jql, asked);
      const flagged = fields.flagged ? issues.filter((i) => isFlagged(i.fields?.[fields.flagged!])) : [];
      const holds = new Map(await mapAtMost(flagged, COMMENT_READS_AT_ONCE, async (i): Promise<[string, Hold]> => {
        // A thread that can't be read (no permission, a timeout) only loses that ticket its reason, not the feature.
        const page = await get(base, headers, `issue/${encodeURIComponent(i.key)}/comment`, { orderBy: "-created", maxResults: "50" }).catch(() => null);
        return [i.key, page ? flagHold(page.comments ?? [], `${base}/browse/${i.key}`) : { reason: "flagged" }];
      }));
      return mapFeature(issues, base, { linkType, fields, holds });
    },
  };
}
