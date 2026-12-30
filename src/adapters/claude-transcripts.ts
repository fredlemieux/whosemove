import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expandHome } from "../paths";
import { mapAtMost } from "./at-most";
import type { AdapterContext, AdapterOptions, HistorySource, PastPr, PastSession } from "./types";

/** Where the index of transcripts is kept. A cache: deleting it only costs a rebuild. */
export const HISTORY_INDEX_PATH = process.env.WORK_HISTORY_INDEX ?? join(homedir(), ".cache/work/history.json");
/** Bumped whenever what an entry holds changes: an index of another version is rebuilt from scratch. */
export const INDEX_VERSION = 1;
const SOURCE = "claude-transcripts";
const MAX_AGE_DAYS = 60;
const DAY_MS = 86_400_000;
/** How much of a transcript is read at once. A longer line is read whole, however long. */
const CHUNK_BYTES = 8 * 1024 * 1024;
const FILES_AT_ONCE = 4;
const STATS_AT_ONCE = 32;

/** What the index keeps of one transcript: how far it has been read, and what matching needs from what was read. */
export interface IndexEntry {
  size: number;
  mtimeMs: number;
  /** Bytes read so far, up to the end of the last whole line. */
  offset: number;
  /** The branch it was on at `offset`, so a PR linked further on is credited to the right branch. */
  branch?: string;
  sessionId: string;
  project: string;
  branches: string[];
  prs: PastPr[];
  startedAt?: string;
}

/** The index file: one entry per transcript, by its path. */
export interface TranscriptIndex {
  version: number;
  files: Record<string, IndexEntry>;
}

const empty = (): TranscriptIndex => ({ version: INDEX_VERSION, files: {} });

/** The index as last written, or an empty one when it's missing, unreadable or of another version. */
export function readIndex(path: string): TranscriptIndex {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    return raw?.version === INDEX_VERSION && raw.files && typeof raw.files === "object" ? raw : empty();
  } catch {
    return empty();
  }
}

/** Writes the index whole or not at all: to a file beside it, then renamed over it. */
export function writeIndex(path: string, index: TranscriptIndex) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(index));
  renameSync(temp, path);
}

const BRANCH = Buffer.from('"gitBranch":"');
const PR_LINK = Buffer.from('"type":"pr-link"');
const TIMESTAMP = Buffer.from('"timestamp":"');
const QUOTE = 0x22;
const NEWLINE = 0x0a;

/** The string value starting at `from`, up to its closing quote, or undefined when it doesn't close in `buf`. */
function valueAt(buf: Buffer, from: number): { value: string; end: number } | undefined {
  const end = buf.indexOf(QUOTE, from);
  return end === -1 ? undefined : { value: buf.toString("utf8", from, end), end };
}

/** The PR a line written by Claude Code when the session opened or pushed to one names, if the line is one. */
function prLinkAt(buf: Buffer, at: number): { repo: string; number: number } | undefined {
  const start = buf.lastIndexOf(NEWLINE, at) + 1;
  const end = buf.indexOf(NEWLINE, at);
  try {
    const line = JSON.parse(buf.toString("utf8", start, end === -1 ? buf.length : end));
    return line?.type === "pr-link" && typeof line.prRepository === "string" && Number.isInteger(line.prNumber)
      ? { repo: line.prRepository, number: line.prNumber }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads whole lines of a transcript into its entry: every branch it was on, and every PR it linked with the branch it
 * was on then. Only these two kinds of text are looked for, not every line parsed. Text quoted inside a message is
 * escaped (\"gitBranch\"), so it never looks like either.
 */
export function scanLines(buf: Buffer, entry: IndexEntry) {
  if (entry.offset === 0 && !entry.startedAt) {
    const t = buf.indexOf(TIMESTAMP);
    const v = t === -1 ? undefined : valueAt(buf, t + TIMESTAMP.length);
    if (v && !Number.isNaN(Date.parse(v.value))) entry.startedAt = v.value;
  }
  let b = buf.indexOf(BRANCH);
  let p = buf.indexOf(PR_LINK);
  while (b !== -1 || p !== -1) {
    if (b !== -1 && (p === -1 || b < p)) {
      const v = valueAt(buf, b + BRANCH.length);
      if (!v) break;
      if (v.value && v.value !== entry.branch) {
        entry.branch = v.value;
        if (!entry.branches.includes(v.value)) entry.branches.push(v.value);
      }
      b = buf.indexOf(BRANCH, v.end);
    } else {
      const pr = prLinkAt(buf, p);
      if (pr && !entry.prs.some((x) => x.repo === pr.repo && x.number === pr.number)) entry.prs.push({ ...pr, ...(entry.branch && { branch: entry.branch }) });
      p = buf.indexOf(PR_LINK, p + PR_LINK.length);
    }
  }
}

/** Reads a transcript on from where its entry left off, a chunk at a time, stopping before a line not yet finished. */
async function readOn(path: string, size: number, entry: IndexEntry) {
  const file = Bun.file(path);
  while (entry.offset < size) {
    let length = CHUNK_BYTES;
    let buf: Buffer;
    let cut: number;
    for (;;) {
      const end = Math.min(size, entry.offset + length);
      buf = Buffer.from(await file.slice(entry.offset, end).arrayBuffer());
      cut = buf.lastIndexOf(NEWLINE);
      if (cut !== -1 || end === size) break;
      length *= 2;
    }
    if (cut === -1) return;
    scanLines(buf.subarray(0, cut + 1), entry);
    entry.offset += cut + 1;
  }
}

export interface Transcript {
  path: string;
  project: string;
  sessionId: string;
  size: number;
  mtimeMs: number;
}

/** The entries of a folder, or none when it isn't one (or is gone). */
const entriesOf = (dir: string) => readdir(dir).catch(() => [] as string[]);

/**
 * Each session's own transcript in the projects folders, newer than `since`. A subagent's, in a folder of its
 * session's, is left out. Everything is asked of the disk without blocking, a few at a time: there can be tens of
 * thousands of them, and the server goes on answering meanwhile.
 */
export async function listTranscripts(dirs: string[], since: number): Promise<Transcript[]> {
  const found: Omit<Transcript, "size" | "mtimeMs">[] = [];
  for (const root of dirs) {
    const projects = await entriesOf(root);
    const names = await mapAtMost(projects, STATS_AT_ONCE, (project) => entriesOf(join(root, project)));
    projects.forEach((project, i) => {
      for (const name of names[i]!.filter((n) => n.endsWith(".jsonl"))) found.push({ path: join(root, project, name), project, sessionId: basename(name, ".jsonl") });
    });
  }
  const stats = await mapAtMost(found, STATS_AT_ONCE, (t) => stat(t.path).catch(() => undefined)); // gone since it was listed
  return found.flatMap((t, i) => {
    const st = stats[i];
    return st?.isFile() && st.mtimeMs >= since ? [{ ...t, size: st.size, mtimeMs: st.mtimeMs }] : [];
  });
}

/** A transcript's entry brought up to date: kept when unchanged, read on when it grew, read again when it shrank. */
export async function updateEntry(t: Transcript, prev: IndexEntry | undefined): Promise<IndexEntry> {
  if (prev && prev.size === t.size && prev.mtimeMs === t.mtimeMs) return prev;
  const fresh = !prev || t.size < prev.offset;
  const entry: IndexEntry = fresh
    ? { size: 0, mtimeMs: 0, offset: 0, sessionId: t.sessionId, project: t.project, branches: [], prs: [] }
    : { ...prev, branches: [...prev.branches], prs: [...prev.prs] };
  await readOn(t.path, t.size, entry);
  return { ...entry, size: t.size, mtimeMs: t.mtimeMs };
}

/** A session as the history port gives it, from its entry. */
const pastSession = (e: IndexEntry): PastSession => {
  const endedAt = new Date(e.mtimeMs).toISOString();
  return { sessionId: e.sessionId, source: SOURCE, project: e.project, branches: e.branches, prs: e.prs, startedAt: e.startedAt ?? endedAt, endedAt };
};

/**
 * Brings the index up to date with the transcripts: new ones read, grown ones read on from where they stopped, and
 * ones gone or older than `since` dropped. Resolves to the new index and whether it changed.
 */
export async function refreshIndex(index: TranscriptIndex, transcripts: Transcript[]): Promise<{ index: TranscriptIndex; changed: boolean }> {
  const entries = await mapAtMost(transcripts, FILES_AT_ONCE, (t) => updateEntry(t, index.files[t.path]));
  const files = Object.fromEntries(transcripts.map((t, i) => [t.path, entries[i]!]));
  const changed = Object.keys(index.files).length !== transcripts.length || transcripts.some((t, i) => index.files[t.path] !== entries[i]);
  return { index: { version: INDEX_VERSION, files }, changed };
}

function options(opts: AdapterOptions, env: AdapterContext["env"]) {
  const { dirs, maxAgeDays = MAX_AGE_DAYS, index = HISTORY_INDEX_PATH } = opts;
  if (dirs !== undefined && !(Array.isArray(dirs) && dirs.every((d) => typeof d === "string"))) throw new Error(`"dirs" must be a list of folders`);
  if (typeof maxAgeDays !== "number" || !(maxAgeDays > 0)) throw new Error(`"maxAgeDays" must be a number of days above 0 (got ${JSON.stringify(maxAgeDays)})`);
  if (typeof index !== "string") throw new Error(`"index" must be a file path`);
  const config = env.CLAUDE_CONFIG_DIR ? expandHome(env.CLAUDE_CONFIG_DIR) : join(homedir(), ".claude");
  return { dirs: ((dirs as string[] | undefined) ?? [join(config, "projects")]).map(expandHome), maxAgeMs: maxAgeDays * DAY_MS, index: expandHome(index) };
}

/**
 * `claude-transcripts` adapter: past Claude Code sessions, read from the transcripts Claude Code keeps in
 * `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`. Options: dirs (projects folders to read instead), maxAgeDays (default 60),
 * index (the cache file). It only reads them, and keeps an index so each read only reads what was appended since.
 */
export function claudeTranscriptsAdapter(opts: AdapterOptions): HistorySource {
  return {
    async collect(ctx) {
      const o = options(opts, ctx.env);
      const { index, changed } = await refreshIndex(readIndex(o.index), await listTranscripts(o.dirs, ctx.now - o.maxAgeMs));
      if (changed) writeIndex(o.index, index);
      return Object.values(index.files).filter((e) => e.branches.length || e.prs.length).map(pastSession);
    },
  };
}
