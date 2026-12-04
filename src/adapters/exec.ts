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
