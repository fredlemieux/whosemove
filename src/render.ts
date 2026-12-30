import type { Need, Snapshot, Stage, WorkItem } from "./types";

const c = (code: number) => (s: string) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = c(2);
const bold = c(1);

const BADGE: Record<Need["kind"], string> = {
  review: "⏳ REVIEW ",
  changes: "✋ CHANGES",
  "bot-changes": "🤖 BOT    ",
  ci: "🔴 CI     ",
  agent: "💬 AGENT  ",
  merge: "✅ MERGE  ",
  "review-approved": "👍 REVIEW+",
  "review-blocked": "⏸️  REVIEW ",
  stale: "💤 STALE  ",
  waiting: "⌛ WAITING",
  retarget: "🔀 RETARGET",
  conflicts: "⚔️  CONFLICT",
};

/** OSC 8 terminal hyperlink: the text stays the same width, it just becomes clickable. */
export const link = (text: string, url: string | undefined) =>
  url && process.stdout.isTTY ? `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\` : text;

const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n));

function waited(iso: string | null): string {
  if (!iso) return "";
  const h = Math.floor((Date.now() - Date.parse(iso)) / 3_600_000);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function renderMyPrs(snap: Snapshot): string[] {
  const prs = snap.myPrs ?? [];
  if (!prs.length) return [];
  const lines = ["", dim(`Your PRs · ${prs.length}`), ""];
  for (const p of prs) {
    const icon = p.waitingOn === "me" ? "👉" : "⌛";
    const ref = link(dim(`#${p.pr.number}`), p.pr.url);
    const shown = trunc(p.itemKey, 22).trimEnd();
    const key = link(bold(shown), snap.needs.find((n) => n.itemKey === p.itemKey)?.links.ticket) + " ".repeat(22 - shown.length);
    const wait = p.waitingOn === "reviewers" && p.since ? ` · ${waited(p.since)}` : "";
    // A stacked PR sits indented under the one it's based on.
    const depth = p.stack?.depth ?? 0;
    const indent = depth ? `${"  ".repeat(depth - 1)}${dim("↳ ")}` : "";
    lines.push(`  ${indent}${icon} ${ref}  ${key} ${trunc(p.pr.title, 44 - 2 * depth)} ${p.status}${dim(wait)}`);
  }
  lines.push("", dim("  👉 your move  ⌛ waiting on reviewers"));
  return lines;
}

function age(iso: string): string {
  const mins = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  return mins < 1 ? "just now" : mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ago`;
}

/** A focus `snap` was narrowed to, and the whole snapshot, whose numbering `work go <n>` goes by. */
export interface NextFocus {
  name: string;
  whole: Snapshot;
}

export function renderNext(snap: Snapshot, all: boolean, focus?: NextFocus): string {
  const listed = (s: Snapshot) => (all ? s.needs : s.needs.filter((n) => n.kind !== "stale"));
  const needs = listed(snap);
  const numbered = listed(focus?.whole ?? snap);
  const stale = snap.needs.length - needs.length;
  const lines = [dim(`Needs you · ${needs.length}${focus ? ` · focus ${focus.name}` : ""} · updated ${age(snap.generatedAt)}`), ""];
  for (const n of needs) {
    const shown = trunc(n.itemKey, 22).trimEnd();
    const key = link(bold(shown), n.links?.ticket) + " ".repeat(22 - shown.length);
    lines.push(` ${String(numbered.indexOf(n) + 1).padStart(2)}  ${BADGE[n.kind]}  ${key} ${trunc(n.summary, 48)} ${link(dim(n.detail), n.links?.pr)}`);
  }
  if (needs.length === 0) lines.push("  Nothing needs you. 🎉");
  if (stale > 0) lines.push("", dim(`  + ${stale} stale (work next --all)`));
  const elsewhere = numbered.length - needs.length;
  if (elsewhere > 0) lines.push(dim(`  + ${elsewhere} hidden in other focuses (work next without --focus)`));
  lines.push(...renderMyPrs(snap));
  for (const e of snap.errors) lines.push(c(33)(`  ⚠ ${e}`));
  lines.push("", dim("  work go <n> to jump"));
  return lines.join("\n");
}

const COLUMNS: { stage: Stage; label: string }[] = [
  { stage: "ready", label: "Ready" },
  { stage: "building", label: "Building" },
  { stage: "pr-draft", label: "Draft PR" },
  { stage: "in-review", label: "In review" },
  { stage: "changes-requested", label: "Changes requested" },
  { stage: "approved", label: "Approved" },
];

function itemLine(i: WorkItem): string {
  const prs = i.prs.map((p) => link(`#${p.number}`, p.url)).join(" ");
  const live = i.sessions.length ? (i.sessions.some((s) => s.waiting) ? " 💬" : " ●") : "";
  return `   ${link(bold(trunc(i.key, 22)), i.ticket?.url)} ${trunc(i.title, 50)} ${dim(prs)}${live}`;
}

export function renderBoard(snap: Snapshot): string {
  const lines: string[] = [];
  for (const col of COLUMNS) {
    const items = snap.items.filter((i) => i.stage === col.stage);
    if (!items.length) continue;
    lines.push(bold(`${col.label} (${items.length})`));
    for (const i of items) lines.push(itemLine(i));
    lines.push("");
  }
  lines.push(bold(`Reviews you owe (${snap.reviewRequests.length})`));
  for (const p of snap.reviewRequests) lines.push(`   ${link(dim(`#${p.number}`), p.url)} ${trunc(p.title, 60)} ${dim(p.author)}`);
  lines.push("", dim("● live session  💬 waiting on you"));
  return lines.join("\n");
}
