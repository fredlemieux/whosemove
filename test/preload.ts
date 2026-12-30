// Run before every test file (bunfig.toml): the history port reads Claude Code's transcripts and writes an index of
// them, so point both at an empty folder of their own rather than this computer's.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "work-history-"));
process.env.CLAUDE_CONFIG_DIR = join(dir, "claude");
process.env.WORK_HISTORY_INDEX = join(dir, "history.json");
