import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

/** The first executable matching `command` on PATH, or undefined when none is found. */
export const findOnPath = (command: string): string | undefined => {
    const file = process.platform === "win32" ? `${command}.exe` : command;
    for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
        if (dir === "") {
            continue;
        }
        const candidate = join(dir, file);
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            // try next PATH entry
        }
    }
    return undefined;
};

/* Is a binary on PATH? On Windows that is `<command>.exe`, the name a spawn without a shell looks for. */
export const onPath = (command: string): boolean => findOnPath(command) !== undefined;
