import { open, rename, rm, writeFile } from "node:fs/promises";
import { errorMessage } from "@intentic/base/errors";
import { callCardTool } from "@intentic/connector-runtime";
import { flag } from "./cli/args.js";
import { type CardCall, exchange, listAccounts, type LocalContext, login } from "./cli/local.js";
import { routeOf } from "./commands.js";
import { accountsFrom, selectAccount } from "./google/accounts.js";
import type { Download, RunAnswer } from "./run.js";

// `gw`, on the agent's PATH through bin/gw. It holds no credential: every command runs in the extension's backend,
// reached through the daemon's door for this turn's shell (server.ts). This side finds the account, sends the files a
// command names, prints what comes back and saves the files that come with it.
// The agent-CLI contract: everything, errors included, goes to stdout, since an agent drops stderr and would read a
// failure as an empty answer. Exit 0 is an answer (an empty search says so in words), 2 is anything else: a usage error,
// a refusal, a failed call.

// `gw ... | head` closes the pipe under us; EPIPE ends the command quietly, not with node's default stack trace.
let piped = false;
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") {
        piped = true;
        return;
    }
    throw error;
});
const out = (line: string): void => {
    if (!piped) {
        process.stdout.write(`${line}\n`);
    }
};

const call: CardCall = async (card, tool, args) => {
    const answer = await callCardTool(card, tool, args);
    if (answer.isError) {
        throw new Error(answer.text);
    }
    return answer.text;
};

// One piece of a file on its way to the backend, well inside what one call to it may carry.
const PIECE = 16 * 1024 * 1024;

// Hands a workspace file over piece by piece, and answers the id the backend keeps it under.
const stage = async (card: string, path: string): Promise<string> => {
    const file = await open(path);
    try {
        const piece = Buffer.alloc(PIECE);
        let id = "";
        for (;;) {
            const { bytesRead } = await file.read(piece, 0, PIECE);
            if (bytesRead === 0 && id !== "") {
                return id;
            }
            const data = piece.toString("base64", 0, bytesRead);
            id = await call(card, "stage", id === "" ? { data } : { data, id });
            if (bytesRead < PIECE) {
                return id;
            }
        }
    } finally {
        await file.close();
    }
};

// Fetches a large file piece by piece beside where it goes, and puts it there once it is whole.
const fetchFile = async (card: string, { path, file, size }: Download, as: string | undefined): Promise<void> => {
    const partial = `${path}.${process.pid}.part`;
    const target = await open(partial, "w");
    try {
        for (let offset = 0; offset < size; ) {
            const answer = await call(card, "download", { file, offset, ...(as === undefined ? {} : { as }) });
            // SAFETY: the card's `download` tool answers exactly these fields (server.ts).
            const { data, total } = JSON.parse(answer) as { readonly data: string; readonly total: number };
            const bytes = Buffer.from(data, "base64");
            if (total !== size || bytes.byteLength === 0) {
                throw new Error(`${path} was not saved: the file changed on Drive while it was downloaded. Run the command again.`);
            }
            await target.write(bytes);
            offset += bytes.byteLength;
        }
        await target.close();
        await rename(partial, path);
    } catch (error) {
        // allow(silent-catch): the download's own failure is the one to say, and the half-written file goes next.
        await target.close().catch(() => undefined);
        await rm(partial, { force: true });
        throw error;
    }
};

const LOCAL = new Map<string, (ctx: LocalContext) => Promise<void>>([
    ["accounts", listAccounts],
    ["auth login", login],
    ["auth exchange", exchange],
]);

const main = async (argv: readonly string[]): Promise<number> => {
    const route = routeOf(argv);
    if (route.kind === "say") {
        out(route.lines.join("\n"));
        return route.exitCode;
    }
    if (route.kind === "local") {
        await LOCAL.get(route.name)?.({ args: route.args, out, env: process.env, call });
        return 0;
    }
    const card = selectAccount(accountsFrom(process.env), flag(route.args, "account")).name;
    const files: Record<string, string> = {};
    for (const path of new Set(route.command.reads?.(route.args))) {
        files[path] = await stage(card, path);
    }
    const answered = await callCardTool(card, "run", { argv: [...argv], files });
    if (answered.isError) {
        throw new Error(answered.text);
    }
    // SAFETY: the card's `run` tool answers a RunAnswer (run.ts).
    const answer = JSON.parse(answered.text) as RunAnswer;
    for (const saved of answer.files) {
        await writeFile(saved.path, Buffer.from(saved.data, "base64"));
    }
    for (const download of answer.downloads) {
        await fetchFile(card, download, flag(route.args, "as"));
    }
    if (answer.output !== "") {
        out(answer.output);
    }
    return answer.exitCode;
};

try {
    process.exitCode = await main(process.argv.slice(2));
} catch (error) {
    // stdout, never stderr: `gw … 2>/dev/null` is an agent reflex. 2 for every failure, so none reads as an answer.
    out(`gw: ${errorMessage(error)}`);
    process.exitCode = 2;
}
