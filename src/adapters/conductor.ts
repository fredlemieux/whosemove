import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AppMatch, SessionApp } from "./apps";

/** Conductor's own database. Only ever opened read-only. */
export const CONDUCTOR_DB = join(homedir(), "Library/Application Support/com.conductor.app/conductor.db");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const CONDUCTOR_URL = new RegExp(`^conductor://workspace\\?id=${UUID}$`);

export interface ConductorWorkspace {
  id: string;
  path: string;
  name: string | null;
  state: string | null;
}

/** Every local workspace with a folder. [] when Conductor isn't installed or its database can't be read. */
export function readWorkspaces(dbPath = CONDUCTOR_DB): ConductorWorkspace[] {
  if (!existsSync(dbPath)) return [];
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    // A workspace you never named goes by its PR's title, where this version of Conductor records one.
    const columns = (db.query("PRAGMA table_info(workspaces)").all() as { name: string }[]).map((c) => c.name);
    const name = columns.includes("pr_title") ? "COALESCE(NULLIF(workspace_name, ''), NULLIF(pr_title, ''))" : "NULLIF(workspace_name, '')";
    return db
      .query(`SELECT id, workspace_path AS path, ${name} AS name, state FROM workspaces WHERE id IS NOT NULL AND workspace_path IS NOT NULL`)
      .all() as ConductorWorkspace[];
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/** The workspace an agent in `cwd` belongs to: the one whose folder is `cwd` or the deepest one containing it. */
export function matchWorkspace(workspaces: ConductorWorkspace[], cwd: string): AppMatch | undefined {
  const inside = (w: ConductorWorkspace) => cwd === w.path || cwd.startsWith(w.path.endsWith("/") ? w.path : `${w.path}/`);
  const w = workspaces.filter(inside).sort((a, b) => b.path.length - a.path.length)[0];
  if (!w || !new RegExp(`^${UUID}$`).test(w.id)) return undefined;
  return {
    name: "Conductor",
    url: `conductor://workspace?id=${w.id}`,
    ...(w.name ? { title: w.name } : {}),
    ...(w.state === "archived" ? { archived: true } : {}),
  };
}

/** `conductor` session app: agents in Conductor workspaces open in Conductor. Reads its database once per refresh. */
export function conductorApp(dbPath = CONDUCTOR_DB): SessionApp {
  let workspaces: ConductorWorkspace[] | undefined;
  return {
    find(cwd) {
      workspaces ??= readWorkspaces(dbPath);
      return matchWorkspace(workspaces, cwd);
    },
  };
}
