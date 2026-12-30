import { randomBytes, X509Certificate } from "node:crypto";
import { checkTools, proxyTool, toolInfo } from "./tools";
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { runGo } from "../actions";
import { openLink } from "../adapters/browser";
import { launch, run } from "../adapters/exec";
import type { PortName } from "../adapters/types";
import { assemble, collectInputs, EVERYTHING, type Inputs, PORTS_ONLY, type ReadScope, readsEveryPort, wire } from "../collect";
import { mergeBlocker } from "../engine";
import type { Config } from "../config";
import { focusRules, focusView } from "../focus";
import { SESSIONS_DIR } from "../session-state";
import type { PullRequest, Snapshot } from "../types";
import { encode, renderSVG } from "../vendor/uqr.mjs";
import { checkForUpdate, headCommit, noteServed, readUpdateState, runUpdate, type ServeUpdate, servedChanges, serveUpdate, serveUpdateLine, shouldCheck } from "../update";
import { handle, loadStatic, stateSocket, tokenOk, type ServeDeps, type Viewer } from "./app";
import { forget, noteRunning, predecessorGone, startReplacement } from "./lifecycle";
import { type ReadClock, readSchedules, readsInFlight } from "./refresh";
import { versionCheck } from "./version-check";

export const TOKEN_PATH = process.env.WORK_SERVE_TOKEN_FILE ?? join(homedir(), ".config/work/serve-token");
const ROOT = join(import.meta.dir, "../..");
/** Sessions also change without the hook (cmux notifications), so poll them gently too. */
const SESSIONS_POLL_MS = 5_000;
/** How often to ask whether a read is due; the read itself waits for its interval and a watcher. */
const DUE_POLL_MS = 5_000;
/** How often to look for a new version (a network fetch only once a day). */
const VERSION_POLL_MS = 5 * 60_000;

/** Long enough for the reply to a restart to reach the page before the server that sent it goes. */
const RESTART_AFTER_MS = 200;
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
export function pairingLines(host: string, url: string, qrImage?: string, localUrl?: string): string[] {
  if (LOOPBACK.has(host)) {
    return [
      `  No QR code: this only listens on ${host}, so a tablet can't reach it.`,
      `  For a tablet: work serve --host tailscale-https (or "serve": { "host": "tailscale-https" } in your config).`,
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
    ...(localUrl ? [`  On this computer: ${localUrl}`] : []),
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

/** This machine's Tailscale name (MagicDNS) from `tailscale status --json`, without the trailing dot. */
export function tailscaleName(statusJson: string): string | undefined {
  try {
    const name = (JSON.parse(statusJson) as { Self?: { DNSName?: string } }).Self?.DNSName;
    return name ? name.replace(/\.$/, "") : undefined;
  } catch {
    return undefined;
  }
}

const HTTPS_HELP =
  "Turn on HTTPS certificates for your tailnet once: https://login.tailscale.com/admin/dns (HTTPS Certificates → Enable).";

/**
 * Puts Tailscale's HTTPS (a real certificate for <machine>.<tailnet>.ts.net) in front of the local server.
 * `tailscale serve` runs in the foreground as our child, so it stops when we do and leaves no config behind.
 * Returns the https origin.
 */
async function startTailscaleHttps(port: number, httpsPort = 443): Promise<string> {
  const name = tailscaleName(await run(["tailscale", "status", "--json"]).catch(() => ""));
  if (!name) throw new Error(`Couldn't get this machine's Tailscale name. Is Tailscale up, with MagicDNS on? (tailscale up)`);
  const child = Bun.spawn(["tailscale", "serve", `--https=${httpsPort}`, `http://127.0.0.1:${port}`], { stdout: "pipe", stderr: "pipe" });
  // `tailscale` can be a wrapper script around the app's binary: stop its children too, or they outlive us.
  const stop = () => {
    Bun.spawnSync(["pkill", "-P", String(child.pid)]);
    child.kill();
  };
  process.on("exit", stop);
  // Pass on what Tailscale says: when HTTPS isn't enabled it prints a link to enable it, then waits and starts by itself.
  let said = "";
  for (const stream of [child.stdout, child.stderr]) {
    void (async () => {
      for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
        said += chunk;
        for (const line of chunk.split("\n")) if (line.trim()) console.log(`  tailscale: ${line.trim()}`);
      }
    })();
  }
  const early = await Promise.race([child.exited, new Promise((r) => setTimeout(() => r("running"), 2_500))]);
  if (early !== "running") throw new Error(`tailscale serve stopped (exit ${early}). ${said.trim()}\n${HTTPS_HELP}`);
  return httpsPort === 443 ? `https://${name}` : `https://${name}:${httpsPort}`;
}

/**
 * A replacement can ask before Tailscale has finished letting go of the server it replaces, and it has no terminal to
 * say so in: it asks again rather than stopping.
 */
const TAKEOVER_TRIES = 5;
const TAKEOVER_TRY_EVERY_MS = 1_000;
async function startTailscaleHttpsOnceFree(replacing: boolean, port: number, httpsPort?: number): Promise<string> {
  for (let tries = replacing ? TAKEOVER_TRIES : 1; ; tries--) {
    try {
      return await startTailscaleHttps(port, httpsPort);
    } catch (e) {
      if (tries <= 1) throw e;
      await new Promise((r) => setTimeout(r, TAKEOVER_TRY_EVERY_MS));
    }
  }
}

/** The HTTPS port the pass-through for remote tools gets on the tailnet: its own origin, apart from the dashboard's. */
export const TOOLS_HTTPS_PORT = 8443;

const RENEW_HELP =
  "A VPN that handles your DNS can stop Tailscale reaching Let's Encrypt: disconnect it for a minute, then restart work serve.";

/** One line about the HTTPS certificate: when it expires, or why Tailscale couldn't get it. */
export function certNote(cert: { validTo?: Date; error?: string }, now = new Date()): string {
  if (!cert.validTo) return `  ⚠ Tailscale couldn't get the HTTPS certificate${cert.error ? ` (${cert.error})` : ""}. ${RENEW_HELP}`;
  const days = Math.floor((cert.validTo.getTime() - now.getTime()) / 86_400_000);
  const until = cert.validTo.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  if (days < 0) return `  ⚠ The HTTPS certificate expired on ${until}. ${RENEW_HELP}`;
  if (days < 30) return `  ⚠ The HTTPS certificate expires in ${days} days (${until}) and Tailscale hasn't renewed it. ${RENEW_HELP}`;
  return `  HTTPS certificate valid until ${until}.`;
}

/** Asks Tailscale for the certificate (fetching or renewing it if needed). The private key is discarded. */
export async function readCert(name: string): Promise<{ validTo?: Date; error?: string }> {
  const p = Bun.spawn(["tailscale", "cert", "--cert-file", "-", "--key-file", "/dev/null", name], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  await p.exited;
  const pem = out.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0];
  if (!pem) return { error: err.trim().split("\n").at(-1)?.slice(0, 200) };
  return { validTo: new Date(new X509Certificate(pem).validTo) };
}

/** Same content, ignoring when it was generated. */
export const sameSnapshot = (a: Snapshot, b: Snapshot) =>
  JSON.stringify({ ...a, generatedAt: "" }) === JSON.stringify({ ...b, generatedAt: "" });

export async function serve(cfg: Config, opts: { host?: string; port?: number; focus?: string }): Promise<void> {
  const mode = opts.host ?? cfg.serve.host;
  // "tailscale-https": listen on this machine only; tailscale serve brings the tablet in over HTTPS.
  const viaHttps = mode === "tailscale-https";
  const host = viaHttps ? "127.0.0.1" : await resolveHost(mode);
  const port = opts.port ?? cfg.serve.port;
  const token = loadOrCreateToken();
  // A replacement takes the port, and Tailscale's, only once the server it replaces has let go.
  const replacing = await predecessorGone();
  // Stopping by signal runs what stopping should: Tailscale's serve goes, and so does this server's note.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => process.exit(0));
  const listeners: { stop(closeActiveConnections?: boolean): unknown }[] = [];
  const sessions = wire("sessions", cfg.sessions);
  // A code host that won't wire shows up as a collection error; here it just means no merge button.
  const codeHost = (() => { try { return wire("codeHost", cfg.codeHost); } catch { return undefined; } })();
  const merge = codeHost?.adapter.merge;
  const latest = codeHost?.adapter.latest;
  const rerunFailed = codeHost?.adapter.rerunFailed;
  const retarget = codeHost?.adapter.retarget;
  const playbookKinds = Object.entries(cfg.playbooks).filter(([, v]) => typeof v === "string" && v).map(([k]) => k);

  const updateChecksOff = !cfg.updateCheck || !!process.env.WORK_NO_UPDATE_CHECK;
  const startedHead = await headCommit();
  const whatsNew = await servedChanges(noteServed(startedHead));
  let restarting = false;
  let updating: Promise<boolean> | undefined;
  let update: ServeUpdate | null = null;

  // Other local web apps: which answer, and (for remote ones) a pass-through on a port and origin of its own.
  let toolsUp = await checkTools(cfg.tools);
  const tools: NonNullable<ServeDeps["tools"]> = { config: cfg.tools, list: () => toolInfo(cfg.tools, toolsUp) };
  if (Object.values(cfg.tools).some((t) => t.remote)) {
    const proxy = Bun.serve({ hostname: host, port: port + 1, fetch: (req) => proxyTool(req, cfg.tools, token) });
    listeners.push(proxy);
    tools.proxyOrigin = viaHttps ? await startTailscaleHttpsOnceFree(replacing, proxy.port ?? port + 1, TOOLS_HTTPS_PORT) : `http://${host}:${proxy.port}`;
  }

  // The features aren't read as the server starts: the first dashboard to look reads them (see readSchedules).
  let inputs: Inputs = await collectInputs(cfg, PORTS_ONLY);
  let snap = assemble(cfg, inputs);
  // The ports every serve.refreshSeconds, and each feature every refreshSeconds of its own.
  const schedules = readSchedules({
    portsMs: cfg.serve.refreshSeconds * 1_000,
    features: cfg.features.map((f) => ({ name: f.name, intervalMs: f.refreshSeconds * 1_000 })),
    now: Date.now,
    watching: () => server.subscriberCount("state") > 0,
    read: (scope) => enqueue(scope),
  });
  /** Reads what `scope` covers, restarting the clocks it covers; resolves to whether it worked. */
  const refresh = (scope: ReadScope) => schedules.read(scope);
  const only = (...ports: PortName[]): ReadScope => ({ ports, features: "none" });
  const rules = focusRules(cfg);
  const deps = {
    token, playbookKinds, sessions,
    quietAfterMinutes: cfg.serve.quietAfterMinutes,
    orbit: cfg.serve.orbit,
    ...(cfg.focus.length && {
      focus: { names: cfg.focus.map((f) => f.name), default: opts.focus ?? cfg.serve.focus, view: (s: Snapshot, name: string) => focusView(s, rules, name) },
    }),
    snapshot: () => snap,
    history: () => inputs.history,
    webDir: join(ROOT, "web"),
    assetsDir: join(ROOT, "assets"),
    files: loadStatic(join(ROOT, "web"), join(ROOT, "assets")),
    go: async (target: string, o: { session: boolean; forceNew: boolean }) => {
      try {
        return await runGo(target, false, { session: o.session, dryRun: false, trustPr: false, forceNew: o.forceNew, json: true }, snap);
      } catch (e) {
        return { ok: false as const, error: (e as Error).message };
      }
    },
    openUrl: async (url: string) => (await openLink(url)).note,
    // A command that never exits would leave the dashboard's request hanging, so it is given ten seconds.
    runOpen: (line: string) => launch(line, 10_000),
    changed: () => setTimeout(() => refresh(only("sessions")), 1_000),
    // A feature's own read error is what the caller needs, rather than the stale snapshot's time.
    refreshNow: async (feature?: string) => {
      if (!(await refresh(feature ? { ports: [], features: [feature] } : EVERYTHING))) throw new Error("the read failed; the server's log says why");
      const error = feature && inputs.features[feature]?.error;
      if (error) throw new Error(error);
      return snap.generatedAt;
    },
    looked: () => schedules.looked(),
    checkVersion: () => checkVersion(true),
    clock: (): ReadClock => reads.clock(schedules.clocks()),
    // After a merge the PR leaves the list; the next refresh shows that.
    // The snapshot can be minutes old, so the code host is asked again first, and the merge is pinned to the commit checked.
    ...(merge && latest && {
      mergePr: async (pr: PullRequest) => {
        const now = await latest(pr, codeHost!.ctx);
        const why = mergeBlocker(now.pr, now.baseCi);
        if (why) {
          void refresh(only("codeHost"));
          return { ok: false as const, reason: why };
        }
        const outcome = await merge(now.pr, codeHost!.ctx, now.head);
        void refresh(only("codeHost"));
        return { ok: true as const, outcome };
      },
    }),
    // Reruns on the PR's latest commit, asked for fresh: the list can be minutes old.
    ...(rerunFailed && latest && {
      rerunCi: async (pr: PullRequest) => {
        try {
          const now = await latest(pr, codeHost!.ctx);
          const runs = await rerunFailed(now.pr, codeHost!.ctx, now.head);
          setTimeout(() => refresh(only("codeHost")), 3_000);
          return { ok: true as const, runs };
        } catch (e) {
          return { ok: false as const, reason: (e as Error).message };
        }
      },
    }),
    // Asked fresh first: only a PR whose stack below has merged moves, and only onto the default branch.
    ...(retarget && latest && {
      retargetPr: async (pr: PullRequest) => {
        try {
          const now = await latest(pr, codeHost!.ctx);
          if (!now.pr.belowMerged || !now.pr.defaultBranch) {
            void refresh(only("codeHost"));
            return { ok: false as const, reason: "the PR below it hasn't merged" };
          }
          await retarget(now.pr, codeHost!.ctx, now.pr.defaultBranch);
          setTimeout(() => refresh(only("codeHost")), 2_000);
          return { ok: true as const, base: now.pr.defaultBranch };
        } catch (e) {
          return { ok: false as const, reason: (e as Error).message };
        }
      },
    }),
    update: () => update,
    // The same program and arguments, so the same port, host and token; the page reconnects once the copy answers.
    // The copy is started first and waits for this server to go: were it not to start, this one carries on serving.
    restart: () => {
      if (restarting) return; // a second device pressed it too: one copy is enough
      const pid = startReplacement();
      restarting = true;
      console.log(`work serve: restarting as pid ${pid}, which writes to its log; stop it with: work serve stop`);
      setTimeout(() => {
        for (const l of listeners) l.stop(true);
        process.exit(0); // on the way out Tailscale's serve is stopped, for the copy to start its own
      }, RESTART_AFTER_MS);
    },
    // One at a time: a second device pressing Update waits for the first one's.
    updateNow: () => (updating ??= (async () => {
      try {
        const { updated } = await runUpdate();
        if (!updated) void checkVersion(false); // nothing new after all: the button goes
        return updated;
      } finally {
        updating = undefined;
      }
    })()),
    whatsNew,
    boot: `${process.pid}-${Date.now()}`,
    tools,
  };

  // Fetches at start, on Refresh, and otherwise once a day; notices a local update (work update, git pull) within minutes.
  const checkVersion = versionCheck({
    off: updateChecksOff,
    due: () => shouldCheck(readUpdateState(), Date.now(), false),
    fetch: () => checkForUpdate(),
    show: async () => {
      const next = serveUpdate(readUpdateState(), startedHead, await headCommit(), updateChecksOff);
      if (JSON.stringify(next) === JSON.stringify(update)) return;
      update = next;
      if (next) console.log(`  ${serveUpdateLine(next)}`);
      socket.publish(server);
    },
  });

  // One read at a time; each publishes only when something changed, and resolves to whether it worked.
  // A read of every port also checks which tools answer.
  // A read the Refresh button stands for (every port, or a feature) says so as it's queued and as it ends, changed or not.
  let queue = Promise.resolve(true);
  const publishClock = () => server.publish("state", JSON.stringify({ type: "clock", clock: deps.clock(), generatedAt: snap.generatedAt }));
  const reads = readsInFlight(cfg.features.map((f) => f.name), publishClock);
  const enqueue = (scope: ReadScope) => {
    queue = reads.track(scope, queue.then(async () => {
      inputs = await collectInputs(cfg, scope, inputs, { waitForHistory: false });
      const next = assemble(cfg, inputs);
      const up = readsEveryPort(scope) ? await checkTools(cfg.tools) : toolsUp;
      const changed = !sameSnapshot(snap, next) || JSON.stringify(up) !== JSON.stringify(toolsUp);
      snap = next;
      toolsUp = up;
      if (changed) socket.publish(server);
      return true;
    }).catch((e) => {
      console.error(`work serve: refresh failed: ${(e as Error).message}`);
      return false;
    }));
    return queue;
  };

  const socket = stateSocket(deps);
  const server = Bun.serve<Viewer>({
    hostname: host,
    port,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/ws") {
        if (!tokenOk(url.searchParams.get("token"), token)) return new Response("missing or wrong token", { status: 401 });
        return srv.upgrade(req, { data: socket.viewer(url) }) ? undefined : new Response("expected a WebSocket", { status: 400 });
      }
      return handle(req, deps);
    },
    websocket: {
      open(ws) {
        socket.open(ws);
        deps.looked();
      },
      message: (ws, raw) => socket.message(ws, raw),
    },
  });

  listeners.push(server);
  const local = `http://${host}:${server.port}`;
  const noted = server.port ?? port;
  noteRunning(noted, { pid: process.pid, url: local });
  process.on("exit", () => forget(noted, process.pid));

  setInterval(() => schedules.tick(), DUE_POLL_MS);
  setInterval(() => refresh(only("sessions")), SESSIONS_POLL_MS);
  setInterval(() => checkVersion(false), VERSION_POLL_MS);
  // The Claude Code hook writes here on every state change: push it to the dashboard at once.
  mkdirSync(SESSIONS_DIR, { recursive: true });
  let pending: ReturnType<typeof setTimeout> | undefined;
  watch(SESSIONS_DIR, () => {
    clearTimeout(pending);
    pending = setTimeout(() => refresh(only("sessions")), 300);
  });

  const origin = viaHttps ? await startTailscaleHttpsOnceFree(replacing, server.port ?? port) : local;
  const url = `${origin}/#token=${token}`;
  console.log(`work serve: listening on ${local}${viaHttps ? `, on your tailnet at ${origin}` : ""}`);
  const shownHost = new URL(origin).hostname;
  let qrImage: string | undefined;
  if (!LOOPBACK.has(shownHost)) {
    qrImage = join(dirname(TOKEN_PATH), "pair-qr.svg");
    writeFileSync(qrImage, svgQr(url), { mode: 0o600 }); // it carries the token
  }
  // Behind tailscale serve we also listen locally, and this computer may not resolve its own ts.net name.
  const localUrl = viaHttps ? `${local}/#token=${token}` : undefined;
  for (const line of pairingLines(shownHost, url, qrImage, localUrl)) console.log(line);
  // Can take ~30 s when Tailscale can't reach Let's Encrypt, so it reports when ready instead of holding up the start.
  if (viaHttps) void readCert(shownHost).then((c) => console.log(certNote(c)));
  void checkVersion(true);
  // The clipboard is for whoever just typed `work serve`: a server with no terminal, or one replacing another, leaves it alone.
  if (process.platform === "darwin" && process.stdout.isTTY && !replacing) {
    try {
      const p = Bun.spawn(["pbcopy"], { stdin: new TextEncoder().encode(url) });
      if ((await p.exited) !== 0) throw new Error("pbcopy failed");
      console.log(`  (copied: with Universal Clipboard, paste it straight into Safari on the iPad)`);
    } catch {
      // clipboard is a nicety
    }
  }
}
