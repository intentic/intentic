import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

// Where bun is, whose `bun check` is the type checker and whose runtime the Vue mapper runs on. The sandbox puts a queue
// wrapper of the same name first on an agent's PATH (heavy-shims); the queue here is entered by queue.ts, once, so that
// one is passed over.

const QUEUE_WRAPPERS = "heavy-shims";

export const bunPath = (env: NodeJS.ProcessEnv = process.env): string => {
    for (const dir of (env["PATH"] ?? "").split(delimiter)) {
        const candidate = join(dir, process.platform === "win32" ? "bun.exe" : "bun");
        if (dir === "" || dir.includes(QUEUE_WRAPPERS)) {
            continue;
        }
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            // not in this directory
        }
    }
    throw new Error("bun, which checks types here, is not on the PATH");
};
