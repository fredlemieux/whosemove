export async function run(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined> } = {},
): Promise<string> {
  const env = { ...(opts.env ?? process.env), CMUX_QUIET: "1" };
  const proc = Bun.spawn(cmd, { cwd: opts.cwd, stdout: "pipe", stderr: "pipe", env });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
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
export const openUrlCommand = (url: string) => [process.platform === "darwin" ? "open" : "xdg-open", url];
