import type { FeatureGraph, FeatureTicket, Ticket } from "../types";
import { envVar } from "./env";
import { mapAtMost } from "./at-most";
import type { AdapterContext, AdapterOptions, TicketSource } from "./types";

const API = "https://api.app.shortcut.com/api/v3";
const BLOCKS = "blocks";
/** How many epics' stories, or outside blockers, are read at once. */
const READS_AT_ONCE = 4;

/** A Shortcut workflow state's type, as whosemove's status category: only a done-type state is done. */
const CATEGORIES: Record<string, string> = { backlog: "new", unstarted: "new", started: "indeterminate", done: "done" };

/** A story's key: what Shortcut's GitHub integration finds in a branch name, e.g. sc-123/add-login. */
export const storyKey = (id: number) => `sc-${id}`;

/** The fields of a Shortcut story this adapter reads. */
export interface Story {
  id: number;
  name?: string;
  app_url?: string;
  workflow_state_id?: number;
  epic_id?: number | null;
  estimate?: number | null;
  archived?: boolean;
  story_links?: { verb: string; subject_id: number; object_id: number }[];
}

export interface State {
  name: string;
  category: string;
}

/** Every workflow state, by id, from GET /workflows. */
export function workflowStates(workflows: { states?: { id: number; name?: string; type: string }[] }[]): Map<number, State> {
  const states = new Map<number, State>();
  for (const w of workflows ?? []) {
    for (const s of w.states ?? []) states.set(s.id, { name: s.name ?? "", category: CATEGORIES[s.type] ?? "" });
  }
  return states;
}

/** One story as a ticket: its state's name as the status, and the state's type as the category. */
function mapStory(story: Story, states: Map<number, State>): Ticket {
  const state = story.workflow_state_id === undefined ? undefined : states.get(story.workflow_state_id);
  return {
    key: storyKey(story.id),
    title: story.name ?? "",
    status: state?.name ?? "",
    statusCategory: state?.category ?? "",
    url: story.app_url ?? "",
  };
}

const blockLinks = (story: Story) => (story.story_links ?? []).filter((l) => l.verb === BLOCKS);

/** The ids of the blockers of the feature's stories that aren't archived, when the feature didn't select them. */
export function outsideBlockerIds(stories: Story[]): number[] {
  const own = new Set(stories.map((s) => s.id));
  const ids = new Set<number>();
  for (const s of stories.filter((x) => !x.archived)) {
    for (const l of blockLinks(s)) if (own.has(l.object_id) && !own.has(l.subject_id)) ids.add(l.subject_id);
  }
  return [...ids];
}

/**
 * Maps the stories of one feature to its tickets and links. Archived stories are left out, and so are the links
 * they're on. Only "blocks" links count, the subject blocking the object. A blocker the feature didn't select comes
 * back as an outside ticket, from `outside`, the blockers read on their own.
 */
export function mapStories(
  stories: Story[],
  opts: { states: Map<number, State>; epics: Map<number, string>; outside?: Story[] },
): Omit<FeatureGraph, "name"> {
  const archived = new Set([...stories, ...(opts.outside ?? [])].filter((s) => s.archived).map((s) => s.id));
  const own = stories.filter((s) => !archived.has(s.id));
  const tickets: FeatureTicket[] = own.map((s) => {
    const group = s.epic_id == null ? undefined : opts.epics.get(s.epic_id);
    return {
      ...mapStory(s, opts.states),
      ...(group && { group }),
      ...(typeof s.estimate === "number" && { size: s.estimate }),
    };
  });
  const outside = (opts.outside ?? []).filter((s) => !archived.has(s.id)).map((s) => ({ ...mapStory(s, opts.states), outside: true }));
  const links = own.flatMap((s) =>
    blockLinks(s)
      .filter((l) => !archived.has(l.subject_id) && !archived.has(l.object_id))
      .map((l) => ({ blocker: storyKey(l.subject_id), blocked: storyKey(l.object_id) })),
  );
  return { tickets: [...tickets, ...outside], links };
}

/** Reads one REST path. whosemove only ever reads Shortcut: this is the only way it calls it, and it only GETs. */
async function get(token: string, path: string): Promise<any> {
  const res = await fetch(`${API}/${path}`, { method: "GET", headers: { "Shortcut-Token": token, Accept: "application/json" } });
  if (!res.ok) throw new Error(`Shortcut ${res.status} reading ${path}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const isId = (x: unknown): x is number => Number.isInteger(x) && (x as number) > 0;

/** What a feature selects: every epic under an objective, or a list of epics. */
type Selection = { objective: number } | { epics: number[] };

function selection(opts: AdapterOptions): Selection {
  const { objective, epics } = opts;
  if (objective !== undefined && epics !== undefined) throw new Error(`a shortcut factory takes an "objective" or "epics", not both`);
  if (isId(objective)) return { objective };
  if (Array.isArray(epics) && epics.length > 0 && epics.every(isId)) return { epics };
  throw new Error(`a shortcut factory needs an "objective" id or a list of "epics" ids`);
}

/**
 * The selected epics' names by id, archived epics left out: an objective's come with its epic list; listed epics are
 * read one by one.
 */
async function epicNames(token: string, picked: Selection): Promise<Map<number, string>> {
  const epics: { id: number; name?: string; archived?: boolean }[] = "objective" in picked
    ? await get(token, `objectives/${picked.objective}/epics`)
    : await mapAtMost(picked.epics, READS_AT_ONCE, (id) => get(token, `epics/${id}`));
  return new Map(epics.filter((e) => !e.archived).map((e) => [e.id, e.name ?? `Epic ${e.id}`]));
}

/** Every story of the selected epics, with the workflow states and epic names to map them. */
async function readSelection(token: string, picked: Selection) {
  const [workflows, epics] = await Promise.all([get(token, "workflows"), epicNames(token, picked)]);
  const perEpic: Story[][] = await mapAtMost([...epics.keys()], READS_AT_ONCE, (id) => get(token, `epics/${id}/stories`));
  return { stories: perEpic.flat(), states: workflowStates(workflows), epics };
}

/**
 * `shortcut` adapter, Shortcut's REST API v3 with an API token. It only reads.
 * Options: objective (an objective's id: every story in its epics) or epics (a list of epic ids), envFile, and
 * env: { token } to rename the variable (default SHORTCUT_API_TOKEN). A story's key is sc-<id>. It only feeds factories:
 * as the tickets port, which lists tickets assigned to you, it refuses.
 */
export function shortcutAdapter(opts: AdapterOptions): TicketSource {
  const token = (ctx: AdapterContext) => envVar(opts, ctx.env, "token", "SHORTCUT_API_TOKEN");
  return {
    async collect() {
      throw new Error(`the shortcut adapter only reads factories (under "features"), not the tickets assigned to you`);
    },
    async features(ctx) {
      const picked = selection(opts);
      const t = token(ctx);
      const { stories, states, epics } = await readSelection(t, picked);
      // A blocker that can't be read only loses its status and title, not the feature: whosemove stands in for it.
      const outside = await mapAtMost(outsideBlockerIds(stories), READS_AT_ONCE, (id) => get(t, `stories/${id}`).catch(() => null));
      return mapStories(stories, { states, epics, outside: outside.filter((s): s is Story => s !== null) });
    },
  };
}
