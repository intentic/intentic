import { tmpdir } from "node:os";
import { join } from "node:path";

// Preload: keeps every suite off the machine's own Cursor hooks file (runtimes/cursor/cursor-hooks.ts). A suite that boots
// a daemon wrote it for real: run inside a sandbox, bootstrap/idle.integration.test.ts pointed the live daemon's Cursor
// turns at a script in its own temp folder, and once that was gone every tool call they made was refused (2026-12-22).
// The folder is made when a hook is written, so a suite that writes none leaves nothing behind.
process.env["INTENTIC_CURSOR_HOOKS_FILE"] = join(tmpdir(), `cursor-hooks-fence-${process.pid}`, "hooks.json");
