import { ListenerMessageSchema } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { InputParametersSchema, type ParameterRef } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { z } from "zod";
import { opt } from "../opt.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openLedger } from "../store/open-document.js";

/* WHAT ARRIVED FROM OUTSIDE (historyRoot/inputs.jsonl): every input that started an agent or would have, with what it came
   in as. The daemon's own record is what an agent picks from when it flags a sender, so a stranger's words can never name
   somebody else into a block. Three lines, the last word on an input winning: it arrived (and what stopped it, if
   anything did), a conversation took it, a block stopped it while it waited. Kept 30 days. */

const ArrivedSchema = z.object({
    kind: z.literal("arrived"),
    id: z.string(),
    at: z.number(),
    source: z.string(),
    title: z.string(),
    // The thing it is about where that outlives it: two inputs on one count as one stopped.
    item: z.string().optional(),
    url: z.string().optional(),
    parameters: InputParametersSchema,
    others: InputParametersSchema.optional(),
    stoppedBy: z.string().optional(),
    // A person put the agent on it.
    pressed: z.literal(true).optional(),
    // The message itself, kept only for one a block stopped, so lifting the block can hand it over.
    message: ListenerMessageSchema.optional(),
});
const TakenSchema = z.object({ kind: z.literal("taken"), at: z.number(), inputs: z.array(z.string()), conversationId: z.string() });
const StoppedSchema = z.object({ kind: z.literal("stopped"), at: z.number(), id: z.string(), block: z.string(), message: ListenerMessageSchema.optional() });
const InputLineSchema = z.discriminatedUnion("kind", [ArrivedSchema, TakenSchema, StoppedSchema]);
type InputLine = z.infer<typeof InputLineSchema>;

export const inputsDocument = defineDocument({
    root: "history",
    path: "inputs.jsonl",
    portability: "carry",
    schema: InputLineSchema,
    granularity: "entries",
    boot: false,
});

const MAX_BYTES = 8_000_000;
const KEEP_LINES = 6_000;
// A stopped message longer than this is not kept: its sender can write as much as the door takes.
const MESSAGE_MOST = 64_000;

/** One input as it now stands. */
export interface InputRecord extends Omit<z.infer<typeof ArrivedSchema>, "kind"> {
    // The conversations it started or went into, the latest last: one message may wake several automations.
    readonly conversations: readonly string[];
    // When anything was last said of it, which is what its keeping counts from.
    readonly lastAt: number;
}
export type ArrivingInput = Omit<InputRecord, "conversations" | "lastAt">;

export interface InputsStore {
    /** Read whole before anything below answers; every write waits for it. */
    readonly ready: () => Promise<void>;
    readonly get: (id: string) => InputRecord | undefined;
    /** Oldest first. */
    readonly all: () => InputRecord[];
    readonly ofConversation: (conversationId: string) => InputRecord[];
    /** When a value was first seen on an input that is still remembered. */
    readonly firstSeen: (parameter: ParameterRef) => number | undefined;
    /** Why a service said whoever a value names works here, on any input still remembered: not every road is told. */
    readonly trustedAs: (parameter: ParameterRef) => string | undefined;
    readonly arrived: (input: ArrivingInput) => Promise<void>;
    readonly taken: (inputs: readonly string[], conversationId: string, at: number) => Promise<void>;
    readonly stopped: (id: string, block: string, at: number, message: InputRecord["message"]) => Promise<void>;
    /** Forgets what is older than `before`, on disk as well. */
    readonly expire: (before: number) => Promise<void>;
}

const keyOf = ({ name, value }: ParameterRef): string => `${name}\n${value}`;
const keepable = (message: InputRecord["message"]): InputRecord["message"] => (message !== undefined && JSON.stringify(message).length <= MESSAGE_MOST ? message : undefined);

/** Where the lines are kept: read once whole, then added to, and gone over when old ones go. */
export interface InputLines {
    readonly read: () => Promise<readonly InputLine[]>;
    readonly append: (line: InputLine) => Promise<unknown>;
    readonly rewrite: (change: (line: InputLine) => InputLine | undefined) => Promise<unknown>;
}

// An input written anew: as it stands, and the conversations it went into.
const linesOf = ({ conversations, lastAt: at, ...input }: InputRecord): InputLine[] => [
    { kind: "arrived", ...input },
    ...conversations.map((conversationId) => ({ kind: "taken" as const, at, inputs: [input.id], conversationId })),
];

// A line without the inputs `kept` says are gone; undefined where nothing is left of it.
const lineWithout = (line: InputLine, kept: (id: string) => boolean): InputLine | undefined => {
    if (line.kind !== "taken") {
        return kept(line.id) ? line : undefined;
    }
    const inputs = line.inputs.filter(kept);
    if (inputs.length === line.inputs.length) {
        return line;
    }
    return inputs.length === 0 ? undefined : { ...line, inputs };
};

export const inputsStore = (lines: InputLines): InputsStore => {
    const records = new Map<string, InputRecord>();
    const byConversation = new Map<string, Set<string>>();
    const first = new Map<string, number>();
    const trusted = new Map<string, string>();

    const seeValues = ({ at, parameters, others = [] }: ArrivingInput): void => {
        for (const parameter of parameters) {
            const key = keyOf(parameter);
            first.set(key, Math.min(first.get(key) ?? at, at));
        }
        for (const parameter of [...parameters, ...others]) {
            if (parameter.trusted !== undefined) {
                trusted.set(keyOf(parameter), parameter.trusted);
            }
        }
    };
    const apply = (line: InputLine): void => {
        switch (line.kind) {
            case "arrived": {
                const { kind: _line, ...input } = line;
                const before = records.get(input.id);
                records.set(input.id, { ...input, at: before?.at ?? input.at, lastAt: input.at, conversations: before?.conversations ?? [] });
                seeValues(input);
                return;
            }
            case "taken":
                for (const id of line.inputs) {
                    const input = records.get(id);
                    if (input !== undefined) {
                        records.set(id, { ...input, lastAt: line.at, conversations: [...input.conversations.filter((each) => each !== line.conversationId), line.conversationId] });
                        byConversation.set(line.conversationId, (byConversation.get(line.conversationId) ?? new Set()).add(id));
                    }
                }
                return;
            case "stopped": {
                const input = records.get(line.id);
                if (input !== undefined) {
                    records.set(line.id, { ...input, lastAt: line.at, stoppedBy: line.block, ...opt("message", line.message) });
                }
            }
        }
    };

    let loading: Promise<void> | undefined;
    const ready = (): Promise<void> => {
        loading ??= lines.read().then((kept) => {
            for (const line of kept) {
                apply(line);
            }
        });
        return loading;
    };
    const write = async (line: InputLine): Promise<void> => {
        await ready();
        // In step with the file before it is on it: whoever asks next must see it, whatever the disk says.
        apply(line);
        await lines.append(line);
    };

    return {
        ready,
        get: (id) => records.get(id),
        all: () => [...records.values()],
        ofConversation: (conversationId) => [...(byConversation.get(conversationId) ?? [])].flatMap((id) => records.get(id) ?? []),
        firstSeen: (parameter) => first.get(keyOf(parameter)),
        trustedAs: (parameter) => trusted.get(keyOf(parameter)),
        arrived: async (input) => {
            const { message, ...rest } = input;
            await write({ kind: "arrived", ...rest, ...opt("message", keepable(message)) });
        },
        taken: async (inputs, conversationId, at) => {
            if (inputs.length > 0) {
                await write({ kind: "taken", at, inputs: [...inputs], conversationId });
            }
        },
        stopped: async (id, block, at, message) => write({ kind: "stopped", at, id, block, ...opt("message", keepable(message)) }),
        expire: async (before) => {
            await ready();
            const kept = [...records.values()].filter(({ lastAt }) => lastAt >= before);
            if (kept.length === records.size) {
                return;
            }
            records.clear();
            byConversation.clear();
            first.clear();
            trusted.clear();
            for (const line of kept.flatMap(linesOf)) {
                apply(line);
            }
            // Asked as each line is gone over: one that arrived again meanwhile is remembered.
            await lines.rewrite((line) => lineWithout(line, (id) => records.has(id)));
        },
    };
};

export const fileInputsStore = (path: string): InputsStore => {
    return inputsStore(openLedger(inputsDocument, path, { cap: { overBytes: MAX_BYTES, keepLines: KEEP_LINES } }));
};
