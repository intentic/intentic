import { createHash } from "node:crypto";
import { z } from "zod";
import type { HeldEngine, HeldLogs } from "../../agent/run/held/held-engine.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { programNow } from "../../agent/run/held/program-now.js";
import { loggedIn, messagesIn, RequestLines, type RequestWords, type Said } from "../../agent/run/held/request-lines.js";
import { messageIn } from "../../agent/run/held/said-lines.js";
import { resolveOnPath } from "../../image/on-path.js";
import { PI_EXTENSION_SOURCE } from "./pi-extension.js";

// Pi as an agent that outlives the daemon (held-engine.ts): its RPC mode's JSON lines, where a command carries an id, its
// `response` the same one, and an extension's dialog is Pi's own request. There is no handshake: a new daemon asks what the one
// before asked as it opened the turn, and is answered as that one was.

type Message = ReturnType<typeof messagesIn>[number];

const DIALOG = "extension_ui_request";
const DIALOG_ANSWER = "extension_ui_response";
const STEER = "steer";

const said = (answer: string, { id, type }: Message): Said | undefined => {
    if (typeof type !== "string") {
        return undefined;
    }
    if (typeof id !== "string") {
        return { kind: "tells", name: type };
    }
    return type === answer ? { kind: "answers", id } : { kind: "asks", id, name: type };
};

const PI_WORDS: RequestWords = { ofClient: (message) => said(DIALOG_ANSWER, message), ofAgent: (message) => said("response", message) };

const isPrompt = ({ type }: Message): boolean => type === "prompt";

const steerIn = (message: Message): string | undefined => (message["type"] === STEER && typeof message["message"] === "string" ? message["message"] : undefined);

// A dialog with a time limit was Pi's to end while no daemon was there, and Pi never says it did.
const ranOut = (message: Message): boolean => message["type"] === DIALOG && typeof message["timeout"] === "number";

const RUN_BEGAN = '"type":"agent_start"';
const RUN_SETTLED = '"type":"agent_settled"';

const DirNoteSchema = z.object({ dir: z.string() });

/** Keeps where the turn's files and its hook socket are, which the agent knows and the next daemon has to. */
export const noteDir = (held: HeldRun, dir: string): Promise<void> => held.note({ dir } satisfies z.infer<typeof DirNoteSchema>);

const dirIn = (notes: readonly unknown[]): string | undefined => notes.flatMap((note) => DirNoteSchema.safeParse(note).data?.dir ?? [])[0];

/** Where a taken-over agent's files and hook socket are; undefined for one this daemon starts. */
export const notedDir = (held: HeldRun | undefined): string | undefined => dirIn(held?.takeover?.notes ?? []);

const past = ({ input, output, notes, ended }: HeldLogs): ReturnType<HeldEngine["past"]> => {
    const messages = messagesIn(input);
    const prompts = messages.filter(isPrompt).length;
    if (prompts === 0) {
        return { not: "it had not been told its prompt yet" };
    }
    if (prompts > 1) {
        // The first one's end put something to a person or ran the repositories' checks, and neither log says what came of it.
        return { not: "it was past its first prompt" };
    }
    if (messages.some(({ type }) => type === "abort")) {
        return { not: "it was being stopped" };
    }
    if (ended && output.lastIndexOf(RUN_SETTLED) <= output.lastIndexOf(RUN_BEGAN)) {
        return { not: "it was gone before its turn was over" };
    }
    if (dirIn(notes) === undefined) {
        return { not: "nothing says where its hooks ask" };
    }
    const steers = messages.flatMap((message) => steerIn(message) ?? []);
    const logged = loggedIn(PI_WORDS, messages, isPrompt);
    return { steered: steers.length, again: steers, lines: (ports) => new RequestLines(PI_WORDS, logged, ports, ranOut) };
};

// What the extension of an agent already running says to the hook socket is the build's that started it, so it is named with
// Pi's own version.
const EXTENSION = createHash("sha256").update(PI_EXTENSION_SOURCE).digest("hex").slice(0, 8);

const says = (line: string, waiting: readonly string[]): number | undefined => {
    const message = messageIn(line) as Message | undefined;
    if (message === undefined) {
        return undefined;
    }
    const steer = steerIn(message);
    if (steer !== undefined) {
        return steer === waiting[0] ? 1 : 0;
    }
    return isPrompt(message) ? 0 : undefined;
};

/** The id Pi's session file names (`<timestamp>_<uuid>.jsonl`): its uuid, which the panel's session name is cut from. */
export const piSessionKey = (sessionFile: string): string => {
    const base = sessionFile.slice(sessionFile.lastIndexOf("/") + 1).replace(/\.jsonl$/u, "");
    return base.slice(base.lastIndexOf("_") + 1);
};

export const PI_HELD: HeldEngine = {
    name: "Pi",
    relays: true,
    now: async () => {
        const program = await programNow(await resolveOnPath("pi"));
        return program === undefined ? undefined : `${program} extension ${EXTENSION}`;
    },
    says,
    answers: (line) => (messageIn(line) as Message | undefined)?.["type"] === DIALOG_ANSWER,
    terminalKey: piSessionKey,
    past,
};
