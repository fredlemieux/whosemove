export async function run(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number } = {},
): Promise<string> {
  const env = { ...(opts.env ?? process.env), CMUX_QUIET: "1" };
  const proc = Bun.spawn(cmd, { cwd: opts.cwd, stdout: "pipe", stderr: "pipe", env });
  let timedOut = false;
  const timer = opts.timeoutMs ? setTimeout(() => ((timedOut = true), proc.kill()), opts.timeoutMs) : undefined;
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).finally(() => clearTimeout(timer));
  if (timedOut) throw new Error(`${cmd.slice(0, 3).join(" ")} timed out after ${opts.timeoutMs}ms`);
  if (code !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")} failed (${code}): ${err.trim().slice(0, 200)}`);
  return out;
}

/** Runs a shell command line, so config can use pipes, ~ and quoting. */
export const sh = (line: string, env?: Record<string, string | undefined>) => run(["sh", "-c", line], { env });

/**
 * Starts a shell command line that launches something, such as an app, and waits only for the shell to exit.
 * Its output is ignored, so a child it leaves running can't hold the call open; a shell still running after
 * `timeoutMs` is killed.
 */
export async function launch(line: string, timeoutMs: number): Promise<void> {
  const proc = Bun.spawn(["sh", "-c", line], { stdin: "ignore", stdout: "ignore", stderr: "ignore", env: { ...process.env, CMUX_QUIET: "1" } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((done) => (timer = setTimeout(() => done("timeout"), timeoutMs)));
  const code = await Promise.race([proc.exited, timedOut]).finally(() => clearTimeout(timer));
  if (code === "timeout") {
    proc.kill();
    throw new Error(`${line.slice(0, 60)} timed out after ${timeoutMs}ms`);
  }
  if (code !== 0) throw new Error(`${line.slice(0, 60)} failed (${code})`);
}

/** Single-quotes a value for safe substitution into a shell command line. */
export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Fills {name} placeholders with shell-quoted values; unknown placeholders are left as-is. */
export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? shellQuote(values[k]!) : m));
}

/** The OS command that opens a URL in the default browser. */
/** The command that opens a link. A link starting with "-" would be read as an option, so it's refused. */
export function openUrlCommand(url: string): string[] {
  if (url.startsWith("-")) throw new Error(`won't open "${url}": a link can't start with "-"`);
  return [process.platform === "darwin" ? "open" : "xdg-open", url];
}
