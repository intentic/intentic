import { basename, join } from "node:path";
import { procFile, readPids } from "../seams/session-processes.js";

/* IS AN APP OF THIS SANDBOX OPEN ON ITS OWNER'S SCREEN (2026-12-28)? Every app there was started through `bin/on-screen`,
   which stays in front of it as its shell for as long as the app runs, whoever started it: a press in the Apps view, an
   extension's own tool (Steam), an agent. So the process table answers for all of them, also after a daemon restart, which
   the source's own list of what it opened does not. Asked by what restarts the sandbox at a moment nobody chose
   (seams/restart/quiet-holds.ts): an update closed the game the owner was playing, since a window there is no editor tab.
   And by what lets the sandbox sleep (bootstrap/platform-presence.ts quietProbes), which closed Steam under its owner for
   the same reason (2026-12-29). */

// What `on-screen` answers itself, opening nothing.
const OPENS_NOTHING = new Set(["--help", "--devtools"]);

/** Whether this process is `on-screen` standing in front of an app: the shell reading it, with a command to run. The kernel
 *  starts it as `/bin/sh <path> …` by its first line, which is also how the launcher spells it (screen-apps.ts). Pure. */
export const showsApp = ([shell, script, command]: readonly string[]): boolean =>
    basename(shell ?? "") === "sh" && basename(script ?? "") === "on-screen" && command !== undefined && !OPENS_NOTHING.has(command);

/** Whether any app of this sandbox is open on the owner's screen now. */
export const appOnScreen = async (procRoot = "/proc"): Promise<boolean> => {
    const commands = await Promise.all((await readPids(procRoot)).map((pid) => procFile(join(procRoot, String(pid), "cmdline"))));
    return commands.some((command) => showsApp(command.split("\0").filter((word) => word !== "")));
};
