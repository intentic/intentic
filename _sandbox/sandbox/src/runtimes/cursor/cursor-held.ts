import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isAskedAgain, UNKNOWN_OUTCOME } from "../../agent/run/held/asked-again.js";
import type { HeldEngine, HeldLogs, TakeoverPorts } from "../../agent/run/held/held-engine.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { programNow } from "../../agent/run/held/program-now.js";
import { loggedIn, messagesIn, RequestLines, type RequestWords, type Said } from "../../agent/run/held/request-lines.js";
import { messageIn, messagesWith } from "../../agent/run/held/said-lines.js";
import { gateScript } from "./cursor-hook-script.js";
import { runtimeCommand } from "./cursor-host.js";
import { lineOf } from "./cursor-lines.js";
import type { HostMessage, WireId } from "./cursor-runtime-protocol.js";
import { cursorSdkEntry } from "./cursor-sdk.js";

// Cursor as an agent that outlives the daemon (held-engine.ts). Its SDK is a library, so what is held is the process this
// package runs it in (cursor-held-host.ts), and the lines are this package's own (cursor-lines.ts). A new daemon opens the
// agent, sends the prompt and waits for the run as the one before did, each answered as that one was. Two things come on top:
//
// - A custom tool's work is done in the daemon, so a call can have died half way with it. Its beginning is noted before it
//   begins: one that never got there is made again, a card that was up over it included, and so is one that only asks or
//   looks. For any other nobody knows what it did, and the agent is told so. It is never made a second time.
// - The hooks ask the daemon over a socket and not over these lines. What they and the next daemon need is noted here and read
//   by cursor-held-hooks.ts.

type Message = ReturnType<typeof messagesIn>[number];

const isId = (value: unknown): value is WireId => typeof value === "string" || typeof value === "number";

const CallSchema = z.object({ call: z.object({ method: z.string() }) });
const methodOf = (message: Message): string | undefined => (message["kind"] === "call" ? CallSchema.safeParse(message).data?.call.method : undefined);

const PromptSchema = z.object({ call: z.object({ prompt: z.string() }) });
const SteerSchema = z.object({ call: z.object({ text: z.string() }) });

const CURSOR_WORDS: RequestWords = {
    ofClient: (message): Said | undefined => {
        const { id, kind } = message;
        if (!isId(id)) {
            return undefined;
        }
        const method = methodOf(message);
        return method === undefined ? (kind === "tool-reply" ? { kind: "answers", id } : undefined) : { kind: "asks", id, name: method };
    },
    ofAgent: ({ id, kind }): Said | undefined => {
        if (kind === "delta") {
            return { kind: "tells", name: "delta" };
        }
        if (!isId(id)) {
            return undefined;
        }
        return kind === "reply" ? { kind: "answers", id } : kind === "tool" ? { kind: "asks", id, name: "tool" } : undefined;
    },
};

const isPrompt = (message: Message): boolean => methodOf(message) === "send";

const HooksNoteSchema = z.object({ hooks: z.string() });
const KitNoteSchema = z.object({ kit: z.string() });
const BegunNoteSchema = z.object({ begun: z.union([z.string(), z.number()]) });

/** What the turn is known to its hook script by, and the folder its role's skills were laid out in. */
export const noteTurn = async (held: HeldRun, hookKey: string, kit: readonly string[]): Promise<void> => {
    await held.note({ hooks: hookKey } satisfies z.infer<typeof HooksNoteSchema>);
    for (const dir of kit) {
        await held.note({ kit: dir } satisfies z.infer<typeof KitNoteSchema>);
    }
};

/** Nothing holds a custom tool's call back any more: from here on it may have done its work. */
export const noteBegun = (held: HeldRun, call: WireId): Promise<void> => held.note({ begun: call } satisfies z.infer<typeof BegunNoteSchema>);

const notedIn = <T,>(notes: readonly unknown[], schema: z.ZodType<T>): T[] =>
    notes.flatMap((note) => {
        const read = schema.safeParse(note);
        return read.success ? [read.data] : [];
    });

/** The folders the turn's daemon laid out for it, which go when the turn is over. */
export const kitNoted = (held: HeldRun): readonly string[] => notedIn(held.takeover?.notes ?? [], KitNoteSchema).map(({ kit }) => kit);

const begunIn = (notes: readonly unknown[]): ReadonlySet<unknown> => new Set(notedIn(notes, BegunNoteSchema).map(({ begun }) => begun));

/** The custom tools' calls whose work had begun with an earlier daemon: a person asked about one has answered. */
export const begunBefore = (held: HeldRun): ReadonlySet<unknown> => begunIn(held.takeover?.notes ?? []);

const ReplySchema = z.object({ id: z.union([z.string(), z.number()]), kind: z.literal("reply"), ok: z.boolean(), value: z.unknown().optional() });

// What the runtime answered, by the request's id.
const repliesIn = (output: Buffer): ReadonlyMap<unknown, z.infer<typeof ReplySchema>> =>
    new Map(
        [...messagesWith(output, '"kind":"reply"')].flatMap((message) => {
            const { data } = ReplySchema.safeParse(message);
            return data === undefined ? [] : [[data.id, data] as const];
        }),
    );

// The steer was not taken, so its client sends it again as a prompt once the run is over (cursor-agent.ts steerInto).
const handedBack = (reply: z.infer<typeof ReplySchema> | undefined): boolean => reply !== undefined && (!reply.ok || reply.value === null || reply.value === "revert_to_followup");

/** What was said into the turn, and whether every prompt after the first says the steers handed back before it and nothing else. */
const saidInto = (messages: readonly Message[], replies: ReturnType<typeof repliesIn>): { readonly steers: readonly string[]; readonly explained: boolean } => {
    const steers: string[] = [];
    const waiting: string[] = [];
    let started = false;
    let explained = true;
    for (const message of messages) {
        const steer = methodOf(message) === "steer" ? SteerSchema.safeParse(message).data?.call.text : undefined;
        if (steer !== undefined) {
            steers.push(steer);
            waiting.push(...(handedBack(replies.get(message.id)) ? [steer] : []));
        }
        if (isPrompt(message)) {
            explained &&= !started || (waiting.length > 0 && waiting.splice(0).join("\n\n") === PromptSchema.safeParse(message).data?.call.prompt);
            started = true;
        }
    }
    return { steers, explained };
};

// A custom tool by the name Cursor knows it under (cursor-tools.ts cursorCustomTools).
const CUSTOM_TOOL = /^mcp__(.+?)__(.+)$/u;
const askedAgain = (name: unknown): boolean => {
    const [, server, tool] = CUSTOM_TOOL.exec(String(name)) ?? [];
    return isAskedAgain(server, tool);
};

const past = ({ input, output, notes, ended }: HeldLogs): ReturnType<HeldEngine["past"]> => {
    const messages = messagesIn(input);
    if (!messages.some(isPrompt)) {
        return { not: "it had not been told its prompt yet" };
    }
    if (messages.some((message) => methodOf(message) === "cancel")) {
        return { not: "it was being stopped" };
    }
    const replies = repliesIn(output);
    const lastWait = messages.findLast((message) => methodOf(message) === "wait");
    if (ended && (lastWait === undefined || !replies.has(lastWait.id))) {
        return { not: "it was gone before its turn was over" };
    }
    const { steers, explained } = saidInto(messages, replies);
    if (!explained) {
        // Its first run's end put a plan to a person or ran the repositories' checks, and neither log says what came of it.
        return { not: "it was past its first prompt" };
    }
    const hookKey = notedIn(notes, HooksNoteSchema)[0]?.hooks;
    if (hookKey === undefined) {
        return { not: "nothing says what its hooks are known by" };
    }
    const begun = begunIn(notes);
    const logged = loggedIn(CURSOR_WORDS, messages, isPrompt);
    // A call of the past nobody makes again: answered here, or of an agent that hears no answer.
    const settled = (message: Message, ports: TakeoverPorts): boolean => {
        const { id, kind, name } = message;
        if (kind !== "tool" || !isId(id) || logged.answered.has(id)) {
            return false;
        }
        if (!ended && begun.has(id) && !askedAgain(name)) {
            const unknown: HostMessage = { kind: "tool-reply", call: id, ok: true, value: { content: [{ type: "text", text: UNKNOWN_OUTCOME }], isError: true } };
            ports.toAgent(Buffer.from(`${lineOf(unknown)}\n`, "utf8"));
            return true;
        }
        return ended;
    };
    return { steered: steers.length, again: steers, hookKey, lines: (ports) => new RequestLines(CURSOR_WORDS, logged, ports, (message) => settled(message, ports)) };
};

// How many of the messages `waiting` a prompt says: one that follows a run carries each that run did not take, a paragraph of
// its own.
const carried = (prompt: string, waiting: readonly string[]): number => {
    for (let count = waiting.length; count > 0; count -= 1) {
        if (`\n\n${prompt}\n\n`.includes(`\n\n${waiting.slice(0, count).join("\n\n")}\n\n`)) {
            return count;
        }
    }
    return 0;
};

const says = (line: string, waiting: readonly string[]): number | undefined => {
    const message = messageIn(line) as Message | undefined;
    if (message === undefined) {
        return undefined;
    }
    if (methodOf(message) === "steer") {
        // The next one in the queue, whatever it reads as: the privacy shield may have masked it on its way (cursor-shield.ts).
        return Math.min(1, waiting.length);
    }
    return isPrompt(message) ? carried(PromptSchema.safeParse(message).data?.call.prompt ?? "", waiting) : undefined;
};

// Where the SDK is loaded from: the engine store's copy or the pack's, or this package's own dependency in a checkout.
const sdkProgram = async (): Promise<string | undefined> => {
    const entry = await cursorSdkEntry();
    if (entry !== undefined) {
        return entry;
    }
    try {
        return fileURLToPath(import.meta.resolve("@cursor/sdk"));
    } catch {
        // allow(silent-catch): an image without the SDK has nothing to hold, and a Cursor turn there says what is missing itself.
        return undefined;
    }
};

// What a runtime already at work says on its lines, and its hooks at the gate, are the build's that started it: named with the
// SDK's own version, so no other build takes it for one of its own.
let wire: Promise<string> | undefined;
const wireNow = (): Promise<string> =>
    (wire ??= (async () => {
        const runtime = runtimeCommand().args.at(-1) ?? "";
        const lines = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./cursor-lines.ts" : "./cursor-lines.js", import.meta.url));
        const hash = createHash("sha256").update(gateScript("", "", 0));
        for (const file of [runtime, lines]) {
            hash.update(await readFile(file));
        }
        return hash.digest("hex").slice(0, 8);
    })());

export const CURSOR_HELD: HeldEngine = {
    name: "Cursor",
    relays: true,
    now: async () => {
        const program = await programNow(await sdkProgram());
        return program === undefined ? undefined : `${program} runtime ${await wireNow()}`;
    },
    says,
    past,
};
