import type { Config } from "./config";
import { expandHome } from "./paths";
import type { FeatureView, Need, PullRequest, Session, Snapshot, WorkItem } from "./types";

/**
 * One named focus (config "focus"), e.g. work or side projects: the part of the snapshot it claims. Something shows in
 * a focus when one of its matchers claims it; a new kind of matcher is a field here, a key in the config's object form,
 * and a claim in CLAIMS.
 */
export interface Focus {
  name: string;
  /** "owner/*" or "owner/name" globs match code-host repos; bare names (globs too) match local repos (worktrees.repos keys). */
  repos: string[];
  /** Claims what is tied to no repo at all, like an agent working in a folder outside every repo. */
  noRepo: boolean;
  /** Claims a ticket with no PR or worktree yet, which no repo can tell apart. */
  tickets: boolean;
}

/** What a thing on the page is tied to, which is all a focus looks at: its repos, and whether it is a ticket. */
export interface Ties {
  /** "owner/name" for a code-host repo, a bare name for a local one. */
  repos: string[];
  /** A ticket's work: with no repo yet, only a focus that claims tickets has it. */
  ticket: boolean;
}

/** What `focusView` needs besides the snapshot: the focuses, where each local repo lives, and the factories that name theirs. */
export interface FocusRules {
  focuses: Focus[];
  /** Local repos by name and folder, so an agent in a repo's own checkout (not a worktree) is tied to it. */
  roots: Record<string, string>;
  /** The focuses a factory names for itself, by factory: these win over its tickets' repos. */
  features: Record<string, string[]>;
}

const glob = (pattern: string) => new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`, "i");

/** A pattern with a slash matches a code-host repo ("owner/name"), one without a local repo's name. */
export function repoMatches(pattern: string, repo: string): boolean {
  return pattern.includes("/") === repo.includes("/") && glob(pattern).test(repo);
}

/** Each matcher's claim. A focus has a thing when any of them does. */
const CLAIMS: ((f: Focus, t: Ties) => boolean)[] = [
  (f, t) => t.repos.some((r) => f.repos.some((p) => repoMatches(p, r))),
  (f, t) => f.noRepo && !t.repos.length && !t.ticket,
  (f, t) => f.tickets && !t.repos.length && t.ticket,
];

export const claims = (f: Focus, t: Ties) => CLAIMS.some((claim) => claim(f, t));

const sameSession = (a: Session, b: Session) => a.surfaceId === b.surfaceId && a.workspaceRef === b.workspaceRef && a.hookSessionId === b.hookSessionId;
const unique = (xs: string[]) => [...new Set(xs)];
const within = (path: string, root: string) => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

/** Works out what each thing in a snapshot is tied to. */
function tiesIn(snap: Snapshot, roots: Record<string, string>) {
  const folders = [
    ...Object.entries(roots).map(([repo, path]) => ({ repo, path })),
    ...snap.items.flatMap((i) => i.worktrees.map((w) => ({ repo: w.repo, path: w.path }))),
  ];
  /** The local repo a folder is in: the one deepest down, as a worktree can sit inside its repo's folder. */
  const repoAt = (path: string) => folders.filter((f) => within(path, f.path)).sort((a, b) => b.path.length - a.path.length)[0]?.repo;
  const cwdRepos = (ss: Session[]) => ss.flatMap((s) => repoAt(s.cwd) ?? []);
  const ofItem = (i: WorkItem): Ties => ({
    repos: unique([...i.prs.map((p) => p.repo), ...i.worktrees.map((w) => w.repo), ...cwdRepos(i.sessions)]),
    ticket: i.ticket !== null,
  });
  const item = (key: string) => snap.items.find((i) => i.key === key);
  const ownerOf = (s: Session) => snap.items.find((i) => i.sessions.some((x) => sameSession(x, s)));
  const ofSession = (s: Session): Ties => {
    const owner = ownerOf(s);
    const own = owner ? ofItem(owner) : { repos: [], ticket: false };
    return { repos: unique([...cwdRepos([s]), ...own.repos]), ticket: own.ticket };
  };
  const ofPr = (pr: PullRequest): Ties => {
    const mine = snap.items.find((i) => i.prs.some((p) => p.url === pr.url));
    return mine ? ofItem(mine) : { repos: [pr.repo], ticket: false };
  };
  const ofNeed = (n: Need): Ties => {
    const pr = n.links.pr && [...snap.items.flatMap((i) => i.prs), ...snap.reviewRequests].find((p) => p.url === n.links.pr);
    if (pr) return ofPr(pr);
    const t = n.target;
    const session = n.kind === "agent" && t.type === "workspace" && snap.sessions.find((s) => s.workspaceRef === t.ref && s.surfaceId === t.surface);
    if (session) return ofSession(session);
    const it = item(n.itemKey);
    return it ? ofItem(it) : { repos: [], ticket: false };
  };
  /** A factory's tickets' repos: those of their PRs, their worktrees and their agents. With none yet, it's tickets. */
  const ofFeature = (f: FeatureView): Ties => ({
    repos: unique(f.cards.flatMap((c) => {
      const it = item(c.key);
      return [...c.prs.map((p) => p.repo), ...cwdRepos(c.sessions), ...(it ? ofItem(it).repos : [])];
    })),
    ticket: true,
  });
  return { ofItem, ofSession, ofPr, ofNeed, ofFeature };
}

/** The focus called `name`; none is an error that names the ones there are. */
export function findFocus(focuses: Focus[], name: string): Focus {
  const focus = focuses.find((f) => f.name === name);
  if (focus) return focus;
  throw new Error(`No focus called "${name}"${focuses.length ? ` (configured: ${focuses.map((f) => f.name).join(", ")})` : `: the config has no "focus" block`}`);
}

/** The snapshot as one focus shows it: only what that focus claims. Errors stay: they are about the reading, not the work. */
export function focusView(snap: Snapshot, rules: FocusRules, name: string): Snapshot {
  const focus = findFocus(rules.focuses, name);
  const ties = tiesIn(snap, rules.roots);
  const has = (t: Ties) => claims(focus, t);
  return {
    ...snap,
    items: snap.items.filter((i) => has(ties.ofItem(i))),
    needs: snap.needs.filter((n) => has(ties.ofNeed(n))),
    myPrs: snap.myPrs.filter((m) => has(ties.ofPr(m.pr))),
    reviewRequests: snap.reviewRequests.filter((p) => has(ties.ofPr(p))),
    sessions: snap.sessions.filter((s) => has(ties.ofSession(s))),
    features: snap.features.filter((f) => rules.features[f.name]?.includes(name) ?? has(ties.ofFeature(f))),
  };
}

/** The rules a config gives: its focuses, the git adapter's repo folders, and each factory's own focus. */
export function focusRules(cfg: Pick<Config, "focus" | "worktrees" | "features">): FocusRules {
  const repos = cfg.worktrees.repos;
  const roots = typeof repos === "object" && repos !== null
    ? Object.fromEntries(Object.entries(repos).flatMap(([name, path]) => (typeof path === "string" ? [[name, expandHome(path)]] : [])))
    : {};
  const features = Object.fromEntries(cfg.features.flatMap((f) => (f.focus ? [[f.name, f.focus]] : [])));
  return { focuses: cfg.focus, roots, features };
}
