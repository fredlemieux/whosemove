import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { runGo } from "../actions";
import { run } from "../adapters/exec";
import { assemble, collectInputs, type Inputs, wire } from "../collect";
import type { Config } from "../config";
import type { PortName } from "../adapters/types";
import { SESSIONS_DIR } from "../session-state";
import type { Snapshot } from "../types";
import { encode, renderSVG } from "../vendor/uqr.mjs";
import { handle, state, tokenOk } from "./app";

export const TOKEN_PATH = process.env.WORK_SERVE_TOKEN_FILE ?? join(homedir(), ".config/work/serve-token");
const ROOT = join(import.meta.dir, "../..");
/** Sessions also change without the hook (cmux notifications), so poll them gently too. */
const SESSIONS_POLL_MS = 5_000;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
const WHITE = "\x1b[47m  \x1b[0m";
const BLACK = "\x1b[40m  \x1b[0m";

/**
 * A QR code drawn with background colours, two spaces per module. Unlike block
 * characters (█▀▄) it doesn't depend on the font or line spacing, which can leave
 * gaps between rows that stop a camera reading it.
 */
export function terminalQr(text: string): string[] {
  return encode(text, { border: 3 }).data.map((row) => row.map((dark) => (dark ? BLACK : WHITE)).join(""));
}

/** The same QR code as an image, for when a terminal won't show it well. */
export function svgQr(text: string): string {
  return renderSVG(text, { border: 3, pixelSize: 12 });
}

/** What to print for pairing a tablet: a QR code to scan when one can reach us, the link either way. */
export function pairingLines(host: string, url: string, qrImage?: string): string[] {
  if (LOOPBACK.has(host)) {
    return [
      `  No QR code: this only listens on ${host}, so a tablet can't reach it.`,
      `  For a tablet: work serve --host tailscale (or "serve": { "host": "tailscale" } in your config).`,
      `  ${url}`,
    ];
  }
  return [
    `  Scan this with the tablet's camera, then Share → Add to Home Screen:`,
    "",
    ...terminalQr(url).map((row) => `  ${row}`),
    "",
    `  Or open: ${url}`,
    ...(qrImage ? [`  Won't scan? The QR code as an image: open ${qrImage}`] : []),
  ];
}

/** The pairing token, created on first use (owner-only file). */
export function loadOrCreateToken(path = TOKEN_PATH): string {
  if (existsSync(path)) {
    const t = readFileSync(path, "utf-8").trim();
    if (t) return t;
  }
  const t = randomBytes(24).toString("base64url");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${t}\n`, { mode: 0o600 });
  return t;
}

/** "tailscale" → this machine's Tailscale IPv4; anything else is used as given. */
export async function resolveHost(host: string): Promise<string> {
  if (host !== "tailscale") return host;
  try {
    const ip = (await run(["tailscale", "ip", "-4"])).trim().split("\n")[0]?.trim();
    if (ip) return ip;
  } catch {
    // fall through
  }
  throw new Error(`Couldn't get this machine's Tailscale address. Is Tailscale up? (tailscale up)`);
}

/** Same content, ignoring when it was generated. */
export const sameSnapshot = (a: Snapshot, b: Snapshot) =>
  JSON.stringify({ ...a, generatedAt: "" }) === JSON.stringify({ ...b, generatedAt: "" });

export async function serve(cfg: Config, opts: { host?: string; port?: number }): Promise<void> {
  const host = await resolveHost(opts.host ?? cfg.serve.host);
  const port = opts.port ?? cfg.serve.port;
  const token = loadOrCreateToken();
  const sessions = wire("sessions", cfg.sessions);
  const playbookKinds = Object.entries(cfg.playbooks).filter(([, v]) => typeof v === "string" && v).map(([k]) => k);

  let inputs: Inputs = await collectInputs(cfg);
  let snap = assemble(cfg, inputs);
  const deps = {
    token, playbookKinds, sessions,
    snapshot: () => snap,
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    go: async (target: string, o: { session: boolean; forceNew: boolean }) => {
      try {
        return await runGo(target, false, { session: o.session, dryRun: false, trustPr: false, forceNew: o.forceNew, json: true }, snap);
      } catch (e) {
        return { ok: false as const, error: (e as Error).message };
      }
    },
    changed: () => setTimeout(() => refresh(["sessions"]), 1_000),
  };

  // One refresh at a time; each publishes only when something changed.
  let queue = Promise.resolve();
  const refresh = (ports?: PortName[]) => {
    queue = queue.then(async () => {
      inputs = await collectInputs(cfg, ports, inputs);
      const next = assemble(cfg, inputs);
      const changed = !sameSnapshot(snap, next);
      snap = next;
      if (changed) server.publish("state", JSON.stringify({ type: "state", ...state(deps) }));
    }).catch((e) => console.error(`work serve: refresh failed: ${(e as Error).message}`));
    return queue;
  };

  const server = Bun.serve({
    hostname: host,
    port,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/ws") {
        if (!tokenOk(url.searchParams.get("token"), token)) return new Response("missing or wrong token", { status: 401 });
        return srv.upgrade(req) ? undefined : new Response("expected a WebSocket", { status: 400 });
      }
      return handle(req, deps);
    },
    websocket: {
      open(ws) {
        ws.subscribe("state");
        ws.send(JSON.stringify({ type: "state", ...state(deps) }));
      },
      message() {},
    },
  });

  setInterval(() => refresh(), cfg.serve.refreshSeconds * 1_000);
  setInterval(() => refresh(["sessions"]), SESSIONS_POLL_MS);
  // The Claude Code hook writes here on every state change: push it to the dashboard at once.
  mkdirSync(SESSIONS_DIR, { recursive: true });
  let pending: ReturnType<typeof setTimeout> | undefined;
  watch(SESSIONS_DIR, () => {
    clearTimeout(pending);
    pending = setTimeout(() => refresh(["sessions"]), 300);
  });

  const url = `http://${host}:${server.port}/#token=${token}`;
  console.log(`work serve: listening on http://${host}:${server.port}`);
  let qrImage: string | undefined;
  if (!LOOPBACK.has(host)) {
    qrImage = join(dirname(TOKEN_PATH), "pair-qr.svg");
    writeFileSync(qrImage, svgQr(url), { mode: 0o600 }); // it carries the token
  }
  for (const line of pairingLines(host, url, qrImage)) console.log(line);
  if (process.platform === "darwin") {
    try {
      const p = Bun.spawn(["pbcopy"], { stdin: new TextEncoder().encode(url) });
      if ((await p.exited) !== 0) throw new Error("pbcopy failed");
      console.log(`  (copied: with Universal Clipboard, paste it straight into Safari on the iPad)`);
    } catch {
      // clipboard is a nicety
    }
  }
}
