import { mkdir, readFile, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { errnoCode } from "@intentic/base/errors";
import type { Logger } from "pino";
import { z } from "zod";
import { agentsHeld } from "./cursor-held-hooks.js";
import { GATE_SCRIPT_NAME, hooksJson } from "./cursor-hook-script.js";

// The machine's one Cursor hooks file (cursor-hooks.ts says what its hooks do): where it is, whether it names this
// daemon's gate script, and putting it there. Any daemon on the machine can rewrite it, so it is read from disk each time.

// Beside every daemon's gate script, the socket that script asks.
export const SOCKET_NAME = "command-guard.sock";

// Fixed by Cursor, not configurable; the one location no workspace or user can move. The env override is test-only: it
// points the suite at a temp dir instead of writing a real machine-global file (fences/cursor-hooks-fence.ts).
export const enterpriseHooksPath = (): string => process.env["INTENTIC_CURSOR_HOOKS_FILE"] ?? "/etc/cursor/hooks.json";

// The hooks file as far as coverage reads it: each hook's commands; an entry of another shape names no script.
const HooksFileSchema = z.object({
    hooks: z.record(z.string(), z.array(z.object({ command: z.string().optional().catch(undefined) }).catch({}))).catch({}),
});

// The hooks file in force, or undefined where it is absent or not one Cursor could read.
const hooksInForce = async (): Promise<z.infer<typeof HooksFileSchema>["hooks"] | undefined> => {
    try {
        return HooksFileSchema.parse(JSON.parse(await readFile(enterpriseHooksPath(), "utf8"))).hooks;
    } catch {
        // an absent or unreadable hooks file installs none of the hooks, which is the answer.
        return undefined;
    }
};

/** Whether the hooks file in force names `scriptPath` for every one of `hooks`. */
export const hooksCover = async (scriptPath: string, hooks: readonly string[]): Promise<boolean> => {
    const installed = await hooksInForce();
    return installed !== undefined && hooks.every((hook) => (installed[hook] ?? []).some((entry) => entry.command?.includes(scriptPath) === true));
};

/** Writes `text` where `path` does not hold it already: an agent the daemon before left at work may be running it right now, and would read half. */
export const writeUnlessThere = async (path: string, text: string, mode: number): Promise<void> => {
    // one that cannot be read is written, and fails there for a reason worth saying.
    if ((await readFile(path, "utf8").catch(() => undefined)) !== text) {
        await writeFile(path, text, { mode });
    }
};

/** Best-effort: a container without /etc access is real; answer is unenforced rules, not refusing to boot. */
export const installHooks = async (scriptPath: string, logger: Logger): Promise<void> => {
    const path = enterpriseHooksPath();
    try {
        await mkdir(dirname(path), { recursive: true });
        await writeUnlessThere(path, hooksJson(scriptPath, agentsHeld()), 0o644);
    } catch (error) {
        logger.warn({ err: error, path }, "cursor: could not install the command-guard hook, rules will not apply");
    }
};

// Another daemon's gate script, where the hooks file in force names one and not `scriptPath`, as hooksJson spells it.
const otherScript = async (scriptPath: string): Promise<string | undefined> => {
    const commands = Object.values((await hooksInForce()) ?? {}).flatMap((entries) => entries.flatMap(({ command }) => command ?? []));
    const scripts = commands.flatMap((command) => command.match(/^node "(.+)" [a-z-]+$/u)?.[1] ?? []);
    return scripts.includes(scriptPath) ? undefined : scripts.find((script) => script.endsWith(`/${GATE_SCRIPT_NAME}`));
};

// Whether nothing listens on a socket: no file there, or one its daemon left behind. Any other failure is not that answer.
const deserted = (socketPath: string): Promise<boolean> =>
    new Promise((resolve) => {
        const call = connect(socketPath);
        call.once("connect", () => {
            call.destroy();
            resolve(false);
        });
        call.once("error", (error) => resolve(["ENOENT", "ECONNREFUSED"].includes(errnoCode(error) ?? "")));
    });

/** Installs this daemon's hooks where the file names another whose socket nobody answers any more. */
export const reclaimHooks = async (scriptPath: string, logger: Logger): Promise<void> => {
    const other = await otherScript(scriptPath);
    if (other === undefined || !(await deserted(join(dirname(other), SOCKET_NAME)))) {
        return;
    }
    logger.warn({ path: enterpriseHooksPath(), other }, "cursor: the hooks file named a daemon that is gone, so this one's hooks are put back");
    await installHooks(scriptPath, logger);
};
