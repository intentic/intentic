import { errorMessage } from "@intentic/base/errors";
import { type Act, type ActionDraft, HeldForApproval } from "./actions.js";
import { bool, flag } from "./cli/args.js";
import { type CommandIo, printJson } from "./cli/command.js";
import { routeOf } from "./commands.js";
import { type Connection, describe, retargetAs } from "./google/accounts.js";
import type { Session } from "./google/session.js";
import type { StagedFiles } from "./staged.js";

// One `gw` command, run in the backend that holds the card's sign-in. What a switch elsewhere would repeat is decided
// here once: whom it acts as, whether it may write, and what a failure looks like; a command is only the API call and
// how to print it. The answer is what `gw` prints and exits with, and the files it saves.

export interface SavedFile {
    readonly path: string;
    readonly data: string;
}

export interface Download {
    readonly path: string;
    readonly file: string;
    readonly size: number;
}

export interface RunAnswer {
    // 0 is an answer (an empty search says so in words), 2 is anything else: a usage error, a refusal, a failed call.
    readonly exitCode: 0 | 2;
    readonly output: string;
    readonly files: readonly SavedFile[];
    readonly downloads: readonly Download[];
}

export interface RunDeps {
    readonly staged: StagedFiles;
    readonly sessionFor: (connection: Connection) => Session;
    // Carries out one outward action as the connection the command runs on.
    readonly actFor: (card: Connection, acting: Connection) => Act;
}

export interface RunInput {
    readonly argv: readonly string[];
    // The staged id of each workspace file the command names, by the path as written.
    readonly files: ReadonlyMap<string, string>;
}

export const runCommand = async (deps: RunDeps, card: Connection, { argv, files }: RunInput): Promise<RunAnswer> => {
    const lines: string[] = [];
    const saved: SavedFile[] = [];
    const downloads: Download[] = [];
    const out = (line: string): void => void lines.push(line);
    const answer = (exitCode: 0 | 2): RunAnswer => ({ exitCode, output: lines.join("\n"), files: saved, downloads });

    const sent = (path: string): string => {
        const id = files.get(path);
        if (id === undefined) {
            throw new Error(`gw did not send ${path}`);
        }
        return id;
    };
    const io: CommandIo = {
        read: (path) => deps.staged.read(sent(path)),
        sealed: async (path) => {
            const file = sent(path);
            const seal = await deps.staged.seal(file);
            if (seal === undefined) {
                throw new Error(`${path} was sent too long ago: run the command again`);
            }
            return { ...seal, file };
        },
        save: (path, bytes) => void saved.push({ path, data: Buffer.from(bytes).toString("base64") }),
        download: (path, { id, size }) => void downloads.push({ path, file: id, size }),
    };

    let waiting: ActionDraft | undefined;
    try {
        const route = routeOf(argv);
        if (route.kind !== "command") {
            throw new Error(route.kind === "say" ? route.lines.join("\n") : `gw ${route.name} runs in the shell`);
        }
        const connection = retargetAs(card, flag(route.args, "as"));
        // Google would refuse this too (narrower scopes), but as an auth error, not the setting the owner chose.
        if (route.command.writes === true && connection.access === "read") {
            out(`"${describe(connection)}" is connected read-only, so ${route.name} is not available.`);
            out("Change it to Read & write on the Google Workspace card if that is what you want.");
            return answer(2);
        }
        const json = bool(route.args, "json");
        const context = { args: route.args, json, out, connection, session: deps.sessionFor(connection), io, act: deps.actFor(card, connection) };
        try {
            await route.command.run(context);
        } catch (error) {
            if (!(error instanceof HeldForApproval)) {
                throw error;
            }
            waiting = error.draft;
            if (json) {
                printJson(context, { held: true, approvalId: error.approvalId, reason: error.reason });
            } else {
                out(error.message);
            }
        }
        return answer(0);
    } catch (error) {
        out(`gw: ${errorMessage(error)}`);
        return answer(2);
    } finally {
        // Everything but an upload that waits for the owner is done with its files.
        for (const id of files.values()) {
            if (id !== waiting?.upload?.file) {
                await deps.staged.drop(id);
            }
        }
    }
};
