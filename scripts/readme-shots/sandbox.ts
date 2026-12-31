// Imported before anything from src/: points every state file whosemove reads or writes at a fresh temporary folder,
// so taking screenshots never touches this computer's own config, cache or agent transcripts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "whosemove-readme-shots-"));
const STATE_FILES = {
  WORK_CONFIG: "config.json",
  WORK_CACHE: "status.json",
  WORK_UPDATE_STATE: "update.json",
  WORK_SERVED_VERSION: "served-version.json",
  WORK_SESSIONS_DIR: "sessions",
  WORK_LEDGER: "launched.json",
  WORK_PROMPTS_DIR: "prompts",
  WORK_HISTORY_INDEX: "history.json",
  WORK_SERVE_DIR: "serve",
  WORK_SERVE_TOKEN_FILE: "serve-token",
  CLAUDE_CONFIG_DIR: "claude",
};
for (const [name, file] of Object.entries(STATE_FILES)) process.env[name] = join(dir, file);
process.env.WORK_NO_UPDATE_CHECK = "1";
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
