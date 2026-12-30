import { deriveStage } from "./engine";
import type { TicketWork } from "./past-sessions";
import type { FeatureCard, FeatureGraph, FeatureTicket, FeatureView, LineState, Move, Need, NeedKind, PastSessionRef, PullRequest, Station, StationSignal, Stage, WorkItem } from "./types";

type Link = FeatureGraph["links"][number];

const EVERY_STATE: Record<LineState, true> = { done: true, "needs-you": true, held: true, "in-review": true, building: true, ready: true, blocked: true };

export const LINE_STATES = Object.keys(EVERY_STATE) as LineState[];

/** The stations whosemove can see for itself, for a feature that doesn't list its own. */
export const DEFAULT_STATIONS: Station[] = [
  { name: "Build", signals: ["worktree"] },
  { name: "Review", signals: ["pr", "review"] },
  { name: "Merge", signals: ["approved"] },
];

const byKeyOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

const unreachable = (x: never): never => {
  throw new Error(`unhandled: ${String(x)}`);
};

export const isDone = (t: Pick<FeatureTicket, "statusCategory">) => t.statusCategory === "done";

/** The stages where a PR is out of draft and with reviewers, as the board's own stage reads its PRs. */
const REVIEWED: ReadonlySet<Stage> = new Set(["in-review", "changes-requested", "approved"]);

const hasWork = (item: WorkItem) => item.prs.length > 0 || item.worktrees.length > 0 || item.sessions.length > 0;

/**
 * The furthest its work has got, as whosemove sees it, reading its PRs the way the board's stage does: every PR
 * approved, a green PR in review, a PR in review, or else work still being built (a draft, a worktree or an agent).
 */
export function signalOf(item: WorkItem | undefined): StationSignal | undefined {
  if (!item) return undefined;
  const stage = deriveStage(item);
  if (stage === "approved") return "approved";
  if (stage === "in-review" && item.prs.some((p) => !p.draft && p.ci === "SUCCESS")) return "review";
  if (REVIEWED.has(stage)) return "pr";
  return hasWork(item) ? "worktree" : undefined;
}

/** The station a ticket is at: the source's own when the feature lists it, else the one its work's signal puts it in. */
export function stationOf(ticket: FeatureTicket, item: WorkItem | undefined, stations: Station[]): Station | undefined {
  if (isDone(ticket)) return undefined;
  const named = stations.find((s) => s.name === ticket.station);
  if (named) return named;
  const signal = signalOf(item);
  return signal && stations.find((s) => s.signals?.includes(signal));
}

export interface LineContext {
  /** Keys of blockers outside the feature. */
  outside?: ReadonlySet<string>;
  /** The station the ticket is at. */
  station?: Station;
}

/**
 * Where a ticket is. Done in the tracker wins; then anything that needs me (a need on its key, or one of its agents
 * waiting); then a hold on it; then a human gate it's at, which is review. Then the furthest its work has got: a PR
 * with reviewers is in review; a draft, a worktree, an agent or a station its source names is being built. With no
 * work started, it's ready once nothing it waits on is left, held when all it waits on is outside the feature, and
 * blocked otherwise.
 */
export function lineState(ticket: FeatureTicket, item: WorkItem | undefined, needs: Need[], waitingOn: string[], ctx: LineContext = {}): LineState {
  if (isDone(ticket)) return "done";
  if (needs.length > 0 || item?.sessions.some((s) => s.waiting)) return "needs-you";
  if (ticket.holds?.length) return "held";
  if (ctx.station?.gate) return "in-review";
  if (item && item.prs.length > 0 && REVIEWED.has(deriveStage(item))) return "in-review";
  if ((item && hasWork(item)) || ctx.station) return "building";
  if (waitingOn.length === 0) return "ready";
  return waitingOn.every((k) => ctx.outside?.has(k)) ? "held" : "blocked";
}

/** What a need asks of me, for a need with no detail of its own. (A need's summary is its ticket's title.) */
const NEED_ASKS: Record<NeedKind, string> = {
  review: "a review to do",
  changes: "changes asked for",
  "bot-changes": "changes a bot asked for",
  ci: "CI is failing",
  agent: "an agent is waiting on you",
  merge: "ready to merge",
  "review-approved": "a review it already has an approval for",
  "review-blocked": "a review waiting on its author",
  stale: "gone quiet",
  waiting: "an agent is waiting on you",
  retarget: "its PR needs a new base",
  conflicts: "merge conflicts",
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const person = (name: string | undefined, why: string): Move => (name ? { who: "person", name, why } : { who: "person", why });

/** Whose move a ticket's PRs make it, read the way the board's stage reads them; none while they're all drafts. */
function reviewMove(prs: PullRequest[], owner: string | undefined): Move | undefined {
  const open = prs.filter((p) => !p.draft);
  const first = open[0] ?? prs[0];
  if (!first) return undefined;
  switch (deriveStage({ prs, worktrees: [] })) {
    case "approved":
      return person(owner ?? first.author, prs.length === 1 ? `PR #${first.number} is approved, ready to merge` : `all ${prs.length} PRs are approved, ready to merge`);
    case "changes-requested": {
      const asked = prs.find((p) => p.reviewDecision === "CHANGES_REQUESTED") ?? first;
      return person(owner ?? asked.author, `changes asked for on PR #${asked.number}`);
    }
    case "in-review": {
      const red = open.find((p) => p.ci === "FAILURE" || p.ci === "ERROR");
      if (red) return person(owner ?? red.author, `CI is failing on PR #${red.number}`);
      const waiting = open.find((p) => p.reviewDecision !== "APPROVED");
      if (waiting) return { who: "reviewers", why: `PR #${waiting.number} is in review` };
      const draft = prs.find((p) => p.draft) ?? first;
      return person(owner ?? draft.author, `PR #${draft.number} is a draft`);
    }
    default:
      return undefined;
  }
}

/** Whose move a card is, and why; nobody's once it's done. */
export function moveOf(card: Pick<FeatureCard, "state" | "waitingOn" | "holds" | "owner" | "prs" | "sessions">, needs: Need[], station?: Station): Move | undefined {
  const at = station ? `at ${station.name}` : undefined;
  switch (card.state) {
    case "done":
      return undefined;
    case "needs-you": {
      const urgent = [...needs].sort((a, b) => a.priority - b.priority)[0];
      return { who: "you", why: urgent ? urgent.detail || NEED_ASKS[urgent.kind] : "an agent is waiting on you" };
    }
    case "held": {
      const hold = card.holds?.[0];
      return hold ? person(card.owner, hold.reason) : { who: "outside", why: `waits on ${card.waitingOn.join(", ")}` };
    }
    case "in-review":
      if (station?.gate) return person(card.owner, `${station.name} is a human gate`);
      return reviewMove(card.prs, card.owner) ?? { who: "reviewers", why: at ?? "in review" };
    case "building": {
      const draft = card.prs.find((p) => p.draft);
      const why = draft ? `PR #${draft.number} is a draft` : at ?? "being built";
      return card.sessions.length ? { who: "agent", why } : person(card.owner ?? draft?.author, why);
    }
    case "ready":
      return { who: "factory", why: "nothing it waits on is left" };
    case "blocked":
      return { who: "upstream", why: `waits on ${plural(card.waitingOn.length, "ticket")}` };
    default:
      return unreachable(card.state);
  }
}

/**
 * Each ticket's wave: 1 when nothing blocks it, else one more than its latest blocker's. `cyclic` lists the tickets
 * in a loop of links, or after one, which can never start and so get no wave here.
 */
export function waves(keys: string[], links: Link[]): { wave: Map<string, number>; cyclic: string[] } {
  const dependants = new Map(keys.map((k) => [k, [] as string[]]));
  const left = new Map(keys.map((k) => [k, 0]));
  for (const l of links) {
    if (!dependants.has(l.blocker) || !left.has(l.blocked)) continue;
    dependants.get(l.blocker)!.push(l.blocked);
    left.set(l.blocked, left.get(l.blocked)! + 1);
  }
  const wave = new Map<string, number>();
  let ready = keys.filter((k) => left.get(k) === 0);
  for (const k of ready) wave.set(k, 1);
  while (ready.length) {
    const next: string[] = [];
    for (const k of ready) {
      for (const d of dependants.get(k)!) {
        wave.set(d, Math.max(wave.get(d) ?? 0, wave.get(k)! + 1));
        left.set(d, left.get(d)! - 1);
        if (left.get(d) === 0) next.push(d);
      }
    }
    ready = next;
  }
  const cyclic = keys.filter((k) => left.get(k)! > 0);
  for (const k of cyclic) wave.delete(k);
  return { wave, cyclic };
}

/**
 * The longest chain of the given tickets, blocker first, where each ticket counts `weight` (1 by default, so the
 * longest by tickets). `order` must put every blocker before what it blocks; ties go to the chain ending first in it.
 */
export function longestChain(order: string[], links: Link[], include: (key: string) => boolean, weight: (key: string) => number = () => 1): string[] {
  const length = new Map<string, number>();
  const prev = new Map<string, string>();
  const blockers = new Map<string, string[]>();
  for (const l of links) blockers.set(l.blocked, [...(blockers.get(l.blocked) ?? []), l.blocker]);
  let end: string | undefined;
  for (const k of order) {
    if (!include(k)) continue;
    let best = 0;
    for (const b of blockers.get(k) ?? []) {
      const n = length.get(b) ?? 0;
      if (n > best) {
        best = n;
        prev.set(k, b);
      }
    }
    length.set(k, best + weight(k));
    if (!end || best + weight(k) > length.get(end)!) end = k;
  }
  const chain: string[] = [];
  for (let k = end; k; k = prev.get(k)) chain.unshift(k);
  return chain;
}

/** How many of `include`'s tickets wait on each one, however far downstream. A ticket left out frees none. */
function downstreamCounts(keys: string[], links: Link[], include: (key: string) => boolean): Map<string, number> {
  const blocks = new Map<string, string[]>();
  for (const l of links) blocks.set(l.blocker, [...(blocks.get(l.blocker) ?? []), l.blocked]);
  return new Map(keys.map((k) => {
    const seen = new Set<string>();
    const visit = (at: string) => {
      for (const d of blocks.get(at) ?? []) {
        if (seen.has(d)) continue;
        seen.add(d);
        visit(d);
      }
    };
    if (!include(k)) return [k, 0];
    visit(k);
    return [k, [...seen].filter(include).length];
  }));
}

function unique(links: Link[]): Link[] {
  const seen = new Set<string>();
  return links.filter((l) => {
    const id = `${l.blocker}\u0000${l.blocked}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

interface Normalised {
  /** Every ticket by key: the feature's own first, then outside ones, then a stand-in for each blocker the source didn't give. */
  tickets: Map<string, FeatureTicket>;
  /** The feature's own tickets, each key once, the first the source gave. */
  own: FeatureTicket[];
  /** Links into the feature's own tickets, each once, with none from a ticket to itself. */
  links: Link[];
  /** Blockers that aren't the feature's own, in key order. */
  outsideKeys: string[];
  warnings: string[];
}

/** Cleans what a source gave: one ticket per key, own tickets over outside ones, and a stand-in for any blocker it left out. */
function normalise(graph: FeatureGraph, stations: Station[]): Normalised {
  const warnings: string[] = [];
  const own: FeatureTicket[] = [];
  const tickets = new Map<string, FeatureTicket>();
  const repeated = new Set<string>();
  for (const t of graph.tickets.filter((x) => !x.outside)) {
    if (tickets.has(t.key)) {
      repeated.add(t.key);
      continue;
    }
    tickets.set(t.key, t);
    own.push(t);
  }
  const both = new Set<string>();
  for (const t of graph.tickets.filter((x) => x.outside)) {
    if (!tickets.has(t.key)) tickets.set(t.key, t);
    else if (own.some((o) => o.key === t.key)) both.add(t.key);
    else repeated.add(t.key);
  }
  if (repeated.size) warnings.push(`The source gave these tickets more than once, so only the first of each is used: ${[...repeated].sort(byKeyOrder).join(", ")}`);
  if (both.size) warnings.push(`The source gave these tickets as both the feature's own and outside it, so they are laid out as its own: ${[...both].sort(byKeyOrder).join(", ")}`);

  const links = unique(graph.links).filter((l) => own.some((t) => t.key === l.blocked) && l.blocker !== l.blocked);
  for (const l of links) {
    if (tickets.has(l.blocker)) continue;
    warnings.push(`${l.blocker} blocks ${l.blocked}, but the source gave no ticket for ${l.blocker}`);
    tickets.set(l.blocker, { key: l.blocker, title: l.blocker, status: "", statusCategory: "", url: "", outside: true });
  }
  const ownKeys = new Set(own.map((t) => t.key));
  const outsideKeys = [...new Set(links.map((l) => l.blocker).filter((k) => !ownKeys.has(k)))].sort(byKeyOrder);

  const stationNames = new Set(stations.map((s) => s.name));
  for (const t of own) {
    if (t.station && !stationNames.has(t.station)) warnings.push(`${t.key} says it's at ${t.station}, which isn't one of this feature's stations`);
  }
  return { tickets, own, links, outsideKeys, warnings };
}

type LaidOut = Omit<FeatureCard, "critical" | "frees">;

/** The chains through the tickets not done yet, and how many each one holds up. */
function paths(cards: LaidOut[], links: Link[], cyclic: string[]) {
  const notDone = new Set(cards.filter((c) => c.state !== "done" && !cyclic.includes(c.key)).map((c) => c.key));
  const unfinished = (k: string) => notDone.has(k);
  const order = cards.map((c) => c.key);
  const sizes = new Map(cards.map((c) => [c.key, c.size]));
  const sized = cards.some((c) => unfinished(c.key) && c.size !== undefined);
  return {
    criticalPath: longestChain(order, links, unfinished),
    heaviestPath: sized ? longestChain(order, links, unfinished, (k) => sizes.get(k) ?? 0) : [],
    frees: downstreamCounts(order, links, unfinished),
  };
}

/** The past agent sessions on a ticket, from what it has to match them on (see past-sessions.ts). */
export type PastSessionsOf = (work: TicketWork) => PastSessionRef[];

/** Lays one feature out in waves and joins each ticket to its work: PRs, worktrees, agents, past agents and needs. */
export function buildFeature(graph: FeatureGraph, items: WorkItem[], needs: Need[], stations: Station[] = DEFAULT_STATIONS, pastSessionsOf?: PastSessionsOf): FeatureView {
  const { tickets, own, links, outsideKeys, warnings } = normalise(graph, stations);
  const outside = new Set(outsideKeys);

  const { wave, cyclic } = waves(own.map((t) => t.key), links);
  if (cyclic.length) {
    warnings.push(`These tickets are in a loop of links, or wait on one, so they are put in a last wave: ${[...cyclic].sort(byKeyOrder).join(", ")}`);
  }
  const lastWave = Math.max(0, ...wave.values()) + 1;

  const itemOf = new Map(items.map((i) => [i.key, i]));
  const laidOut: LaidOut[] = own.map((source) => {
    const { station: _claimed, ...t } = source;
    const blockedBy = links.filter((l) => l.blocked === t.key).map((l) => l.blocker).sort(byKeyOrder);
    const waitingOn = blockedBy.filter((k) => !isDone(tickets.get(k)!));
    const item = itemOf.get(t.key);
    const ticketNeeds = needs.filter((n) => n.itemKey === t.key);
    const station = stationOf(source, item, stations);
    const card: LaidOut = {
      ...t,
      wave: wave.get(t.key) ?? lastWave,
      state: lineState(t, item, ticketNeeds, waitingOn, { outside, station }),
      blockedBy,
      blocks: links.filter((l) => l.blocker === t.key).map((l) => l.blocked).sort(byKeyOrder),
      waitingOn,
      ...(station && { station: station.name }),
      prs: item?.prs ?? [],
      sessions: item?.sessions ?? [],
      pastSessions: pastSessionsOf?.({
        key: t.key, prs: item?.prs ?? [], worktreeBranches: item?.worktrees.map((w) => w.branch) ?? [],
        liveIds: (item?.sessions ?? []).flatMap((s) => (s.hookSessionId ? [s.hookSessionId] : [])),
      }) ?? [],
    };
    const move = moveOf(card, ticketNeeds, station);
    return move ? { ...card, move } : card;
  });
  laidOut.sort((a, b) => a.wave - b.wave || byKeyOrder(a.key, b.key));

  for (const k of outsideKeys) {
    const held = laidOut.filter((c) => c.waitingOn.includes(k)).map((c) => c.key);
    if (held.length) warnings.push(`${k}, outside the feature, isn't done and holds up ${held.join(", ")}`);
  }

  const { criticalPath, heaviestPath, frees } = paths(laidOut, links, cyclic);
  const cards: FeatureCard[] = laidOut.map((c) => ({ ...c, critical: criticalPath.includes(c.key), frees: frees.get(c.key) ?? 0 }));

  const counts = Object.fromEntries(LINE_STATES.map((s) => [s, 0])) as Record<LineState, number>;
  for (const c of cards) counts[c.state]++;

  return { name: graph.name, cards, outside: outsideKeys.map((k) => tickets.get(k)!), criticalPath, heaviestPath, stations, counts, warnings };
}

/** Lays out every feature, each with its own stations, or DEFAULT_STATIONS when it lists none. */
export function buildFeatures(graphs: FeatureGraph[], items: WorkItem[], needs: Need[], stationsFor: (name: string) => Station[] | undefined, pastSessionsOf?: PastSessionsOf): FeatureView[] {
  return graphs.map((g) => buildFeature(g, items, needs, stationsFor(g.name) ?? DEFAULT_STATIONS, pastSessionsOf));
}
