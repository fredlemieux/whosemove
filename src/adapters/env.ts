import { existsSync, readFileSync } from "node:fs";
import { expandHome } from "../paths";
import type { AdapterOptions } from "./types";

/** KEY=value lines; ignores blanks, comments and `export `; strips matching quotes. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2]!;
    const quoted = value.match(/^(['"])(.*)\1$/);
    value = quoted ? quoted[2]! : value.replace(/\s+#.*$/, "");
    out[m[1]!] = value;
  }
  return out;
}

/**
 * The environment an adapter sees: its envFile(s) in order (later files override earlier),
 * then the real process environment on top, as dotenv does.
 */
export function adapterEnv(opts: AdapterOptions, base: Record<string, string | undefined> = process.env) {
  const files = opts.envFile === undefined ? [] : Array.isArray(opts.envFile) ? opts.envFile : [opts.envFile];
  const fromFiles: Record<string, string> = {};
  for (const f of files) {
    if (typeof f !== "string") throw new Error(`envFile must be a path or a list of paths`);
    const path = expandHome(f);
    if (!existsSync(path)) throw new Error(`envFile not found: ${f}`);
    Object.assign(fromFiles, parseDotenv(readFileSync(path, "utf-8")));
  }
  return { ...fromFiles, ...base };
}

/** Reads a variable through the adapter's `env` name mapping, e.g. env: { token: "MY_JIRA_TOKEN" }. */
export function envVar(
  opts: AdapterOptions,
  env: Record<string, string | undefined>,
  role: string,
  defaultName: string,
): string {
  const mapping = (opts.env ?? {}) as Record<string, unknown>;
  const name = typeof mapping[role] === "string" ? (mapping[role] as string) : defaultName;
  const value = env[name];
  if (!value) throw new Error(`${name} is not set (set it, add an envFile, or map env.${role} to another name)`);
  return value;
}
