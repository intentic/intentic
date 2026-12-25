import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandGuard, GuardOutcome } from "../../guard/command-guard.js";
import { createLogger } from "../../logger.js";
import { type CursorGateTurn, createCursorHookService, type CursorHookService } from "./cursor-hooks.js";

// Cursor's hooks as Cursor runs them, for the suites over them: the service on a socket of its own, and the generated
// script as a real child process. Not part of the build.

const SCRIPT = "intentic-command-guard.mjs";

export interface Ran {
    readonly stdout: string;
    readonly code: number | null;
}

// One child process: its output and exit code, stdin closed after `stdin`.
export const ran = (file: string, args: readonly string[], options: { readonly stdin?: string; readonly cwd?: string } = {}): Promise<Ran> =>
    new Promise((settle) => {
        const child = execFile(file, args, { cwd: options.cwd, maxBuffer: 16 * 1024 * 1024 });
        child.stdin?.end(options.stdin ?? "");
        let stdout = "";
        child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.on("close", (code) => settle({ stdout, code }));
    });

/** A command line run as Cursor's own shell runs it. */
export const shell = (command: string, cwd?: string): Promise<Ran> => ran("/bin/sh", ["-c", command], cwd === undefined ? {} : { cwd });

export interface HookRig {
    readonly hooks: CursorHookService;
    readonly dir: string;
    readonly script: string;
    // The machine's hooks file, a temp one here.
    readonly hooksFile: string;
    // One mode of the script on a payload: what it printed, parsed.
    readonly ask: (mode: string, payload: unknown) => Promise<Record<string, unknown>>;
    // The input preToolUse answers a shell call of agent-1 with.
    readonly wrapped: (command: string, cwd?: string) => Promise<{ command: string; cwd?: string }>;
}

const open: CursorHookService[] = [];
let fenced: string | undefined;

/** The service started over temp files; `closeHooks` belongs in the suite's afterEach. */
export const startHooks = async (): Promise<HookRig> => {
    fenced ??= process.env["INTENTIC_CURSOR_HOOKS_FILE"] ?? "";
    const hooksFile = join(mkdtempSync(join(tmpdir(), "cursor-etc-")), "hooks.json");
    process.env["INTENTIC_CURSOR_HOOKS_FILE"] = hooksFile;
    const { hooks, dir } = await anotherDaemon();
    const script = join(dir, SCRIPT);
    // SAFETY: every asking mode prints one JSON object, its answer or its fallback.
    const ask = async (mode: string, payload: unknown) => JSON.parse((await ran("node", [script, mode], { stdin: JSON.stringify(payload) })).stdout) as Record<string, unknown>;
    return {
        hooks,
        dir,
        script,
        hooksFile,
        ask,
        wrapped: async (command, cwd) => {
            const answer = await ask("pre-tool", { conversation_id: "agent-1", tool_name: "Shell", tool_input: { command, ...(cwd === undefined ? {} : { cwd }) } });
            // SAFETY: a shell call on a live turn is answered with its input rewritten; a refusal fails the read after this.
            return answer["updated_input"] as { command: string; cwd?: string };
        },
    };
};

/** A second daemon's hook service, on a socket of its own and the same hooks file. */
export const anotherDaemon = async (): Promise<{ readonly hooks: CursorHookService; readonly dir: string }> => {
    const dir = mkdtempSync(join(tmpdir(), "cursor-hooks-"));
    const hooks = createCursorHookService(dir, createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" }));
    await hooks.start();
    open.push(hooks);
    return { hooks, dir };
};

export const closeHooks = async (): Promise<void> => {
    await Promise.all(open.splice(0).map((hooks) => hooks.close()));
    // Back to the package's fence (fences/cursor-hooks-fence.ts), never to the machine's own file.
    process.env["INTENTIC_CURSOR_HOOKS_FILE"] = fenced;
};

/** A gate that answers every command with one outcome, recording what it was asked. */
export const gateSaying = (outcome: GuardOutcome, asked: { command: string; cwd: string | undefined }[] = []): CommandGuard => ({
    enforcing: true,
    // eslint-disable-next-line require-yield
    async *consult(command, _subject, where) {
        asked.push({ command, cwd: where?.cwd });
        return outcome;
    },
});

/** One live turn of agent-1, allowed everything unless told otherwise. */
export const hookedTurn = (fields: Partial<CursorGateTurn> = {}): CursorGateTurn => ({ conversationId: "agent-1", gate: gateSaying({ allow: true }), push: () => {}, ...fields });
