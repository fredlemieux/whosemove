import type { FeatureCard, FeatureGraph, FeatureTicket, FeatureView, LineState, Need, WorkItem } from "./types";

type Link = FeatureGraph["links"][number];

export const LINE_STATES: LineState[] = ["done", "needs-you", "in-review", "building", "ready", "blocked"];

const byKeyOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export const isDone = (t: Pick<FeatureTicket, "statusCategory">) => t.statusCategory === "done";

/**
 * Where a ticket is. Done in the tracker wins; then anything that needs me (a need on its key, or one of its agents
 * waiting); then the furthest its work has got (a PR, a worktree or an agent). With no work started, it's ready
 * once nothing it waits on is left.
 */
export function lineState(ticket: FeatureTicket, item: WorkItem | undefined, needs: Need[], waitingOn: string[]): LineState {
  if (isDone(ticket)) return "done";
  if (needs.length > 0 || item?.sessions.some((s) => s.waiting)) return "needs-you";
  if (item && item.prs.length > 0) return "in-review";
  if (item && (item.worktrees.length > 0 || item.sessions.length > 0)) return "building";
  return waitingOn.length === 0 ? "ready" : "blocked";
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
  return { wave, cyclic: keys.filter((k) => left.get(k)! > 0) };
}

/** The longest chain of the given tickets, blocker first. `order` must put every blocker before what it blocks. */
export function longestChain(order: string[], links: Link[], include: (key: string) => boolean): string[] {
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
    length.set(k, best + 1);
    if (!end || best + 1 > length.get(end)!) end = k;
  }
  const chain: string[] = [];
  for (let k = end; k; k = prev.get(k)) chain.unshift(k);
  return chain;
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

/** Lays one feature out in waves and joins each ticket to its work: PRs, worktrees, agents and needs. */
export function buildFeature(graph: FeatureGraph, items: WorkItem[], needs: Need[]): FeatureView {
  const warnings: string[] = [];
  const tickets = new Map(graph.tickets.map((t) => [t.key, t]));
  const own = graph.tickets.filter((t) => !t.outside);
  const ownKeys = new Set(own.map((t) => t.key));
  const links = unique(graph.links).filter((l) => ownKeys.has(l.blocked) && l.blocker !== l.blocked);

  for (const l of links) {
    if (tickets.has(l.blocker)) continue;
    warnings.push(`${l.blocker} blocks ${l.blocked}, but the source gave no ticket for ${l.blocker}`);
    tickets.set(l.blocker, { key: l.blocker, title: l.blocker, status: "", statusCategory: "", url: "", outside: true });
  }
  const outsideKeys = [...new Set(links.map((l) => l.blocker).filter((k) => !ownKeys.has(k)))].sort(byKeyOrder);

  const { wave, cyclic } = waves(own.map((t) => t.key), links);
  if (cyclic.length) {
    warnings.push(`These tickets are in a loop of links, or wait on one, so they are put in a last wave: ${cyclic.sort(byKeyOrder).join(", ")}`);
  }
  const lastWave = Math.max(0, ...wave.values()) + 1;

  const itemOf = new Map(items.map((i) => [i.key, i]));
  const cards: FeatureCard[] = own.map((t) => {
    const blockedBy = links.filter((l) => l.blocked === t.key).map((l) => l.blocker).sort(byKeyOrder);
    const waitingOn = blockedBy.filter((k) => !isDone(tickets.get(k)!));
    const item = itemOf.get(t.key);
    return {
      ...t,
      wave: wave.get(t.key) ?? lastWave,
      state: lineState(t, item, needs.filter((n) => n.itemKey === t.key), waitingOn),
      blockedBy,
      blocks: links.filter((l) => l.blocker === t.key).map((l) => l.blocked).sort(byKeyOrder),
      waitingOn,
      critical: false,
      prs: item?.prs ?? [],
      sessions: item?.sessions ?? [],
    };
  });
  cards.sort((a, b) => a.wave - b.wave || byKeyOrder(a.key, b.key));

  for (const k of outsideKeys) {
    const held = cards.filter((c) => c.waitingOn.includes(k)).map((c) => c.key);
    if (held.length) warnings.push(`${k}, outside the feature, isn't done and holds up ${held.join(", ")}`);
  }

  const notDone = new Set(cards.filter((c) => c.state !== "done" && !cyclic.includes(c.key)).map((c) => c.key));
  const criticalPath = longestChain(cards.map((c) => c.key), links, (k) => notDone.has(k));
  for (const c of cards) c.critical = criticalPath.includes(c.key);

  const counts = Object.fromEntries(LINE_STATES.map((s) => [s, 0])) as Record<LineState, number>;
  for (const c of cards) counts[c.state]++;

  return { name: graph.name, cards, outside: outsideKeys.map((k) => tickets.get(k)!), criticalPath, counts, warnings };
}

export function buildFeatures(graphs: FeatureGraph[], items: WorkItem[], needs: Need[]): FeatureView[] {
  return graphs.map((g) => buildFeature(g, items, needs));
}
