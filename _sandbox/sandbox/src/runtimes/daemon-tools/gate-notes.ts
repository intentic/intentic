import { createHash } from "node:crypto";
import { z } from "zod";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import type { PolicyVerdict } from "./policy-gate.js";

// What the policy gate said of each call of a turn whose agent outlives the daemon (agent/run/held), by the runtime's id
// for the call: one whose answer was lost with its daemon is asked about again, and the next daemon gives the same one,
// with no second card before a person who already answered.

const VerdictSchema = z.discriminatedUnion("decision", [
    z.object({ decision: z.literal("allow"), context: z.string().optional() }),
    z.object({ decision: z.literal("deny"), reason: z.string() }),
    z.object({ decision: z.literal("rewrite"), input: z.unknown(), context: z.string().optional() }),
]);

// What a loop's hook made of a call once it had its say too.
const GateRecordSchema = z.object({
    // Whether the call ran.
    allowed: z.boolean(),
    // Reaching the answer put a card in front of a person.
    asked: z.boolean(),
    // The command as the model wrote it, where another ran.
    said: z.string().optional(),
});

const GateNoteSchema = z.object({
    call: z.string(),
    // What the call asked for, which is what was answered: a model's server may give the next call the same id.
    asks: z.string(),
    // The policy's word, before the loop made its own of it (a shell line's wrapper, a secret resolved): a note holds no secret.
    verdict: VerdictSchema,
    record: GateRecordSchema.optional(),
});

type GateNote = z.infer<typeof GateNoteSchema>;
type GateRecord = NonNullable<GateNote["record"]>;

/** A call as the runtime's hook puts it. */
export interface NotedCall {
    readonly id?: string | undefined;
    readonly tool: string;
    readonly input: unknown;
    readonly cwd?: string | undefined;
}

export interface GateNotes {
    /** What an earlier daemon's gate said of this very call, told once; undefined for one nobody has answered. */
    readonly given: (call: NotedCall) => { readonly verdict: PolicyVerdict; readonly record?: GateRecord | undefined } | undefined;
    /** Written before the answer goes out. */
    readonly keep: (call: NotedCall, verdict: PolicyVerdict, record?: GateRecord) => Promise<void>;
    /** What the earlier daemons' hooks made of the turn's calls. */
    readonly records: ReadonlyMap<string, GateRecord>;
}

const asksOf = ({ tool, input, cwd }: NotedCall): string => createHash("sha256").update(JSON.stringify([tool, input, cwd])).digest("hex");

export const gateNotesOf = (held: HeldRun | undefined): GateNotes => {
    const before = new Map(
        (held?.takeover?.notes ?? []).flatMap((note) => {
            const { data } = GateNoteSchema.safeParse(note);
            return data === undefined ? [] : [[data.call, data] as const];
        }),
    );
    return {
        records: new Map([...before].flatMap(([call, { record }]) => (record === undefined ? [] : [[call, record]]))),
        given: (call) => {
            const note = call.id === undefined ? undefined : before.get(call.id);
            if (note === undefined || note.asks !== asksOf(call)) {
                return undefined;
            }
            before.delete(note.call);
            // SAFETY: the schema is PolicyVerdict's own three shapes; zod says an unknown input may be absent, which the policy never leaves out.
            return { verdict: note.verdict as PolicyVerdict, record: note.record };
        },
        keep: async (call, verdict, record) => {
            if (held !== undefined && call.id !== undefined) {
                await held.note({ call: call.id, asks: asksOf(call), verdict, record });
            }
        },
    };
};
