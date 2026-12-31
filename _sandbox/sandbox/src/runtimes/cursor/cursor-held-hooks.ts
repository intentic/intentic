import { randomUUID } from "node:crypto";
import { within } from "@intentic/base/async";
import { z } from "zod";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { opt } from "../../opt.js";
import { rebuilt } from "../../seams/rebuilt-parts.js";
import { type GateNotes, gateNotesOf } from "../daemon-tools/gate-notes.js";

// The hooks (cursor-hooks.ts) of a turn whose agent outlives the daemon. Cursor asks before every tool, daemon or no daemon,
// and a call nobody checked must not run. So the agent is started with a key in its environment, which each run of the hook
// script it starts carries and shows with everything it asks (cursor-hook-script.ts):
//
// - With no daemon to answer, the script of a marked call goes on asking, and refuses the call when none came.
// - A daemon that does not know the key yet lets the call wait for the turn, since it may be about to go on with it, and
//   refuses it when the turn does not come. The answer for a call outside every turn, which lets it run, is not one a marked
//   call can get.
// - A marked call is its turn's, whatever conversation it names: a subagent of Cursor's asks under an id of its own.
//
// What was answered is noted before the answer goes out, so a daemon asked the same again after the one before died says the
// same, with no second card before a person who answered already.

/** Whether an agent may outlive this daemon: what its hook files are written for. */
export const agentsHeld = (): boolean => rebuilt("held-agents") && rebuilt("held-engines");

// As long as a holder keeps an agent no daemon came for (held/holder-client.ts).
export const COMES_WITHIN_MS = 10 * 60_000;

const WrappedNoteSchema = z.object({ wrapped: z.string(), said: z.string(), cwd: z.string().optional() });
const LetNoteSchema = z.object({ let: z.string() });
const HandedNoteSchema = z.object({ handed: z.string(), to: z.string().optional() });

/** A shell command an earlier daemon wrapped and nobody was handed, as the model wrote it: a note holds no secret and no value the privacy shield keeps back. */
export interface LeftCommand {
    readonly said: string;
    /** The folder it runs in, where that held a token of the shield's. */
    readonly cwd?: string | undefined;
    /** The gate let it run. */
    readonly allowed: boolean;
    /** The run of the script it was being handed to as its daemon died. */
    readonly to?: string | undefined;
}

/** The shell commands of one turn, which its daemon holds under the id their wrapper carries. */
export interface CommandNotes {
    readonly wrapped: (id: string, command: { readonly said: string; readonly cwd: string | undefined }) => Promise<void>;
    readonly allowed: (id: string) => Promise<void>;
    readonly handed: (id: string, to: string | undefined) => Promise<void>;
    /** What an earlier daemon had of `id`, told once. */
    readonly left: (id: string) => LeftCommand | undefined;
}

/** The hooks' side of a held turn. */
export interface HeldHooks {
    readonly key: string;
    /** Resolves once the turn stands where its agent does, so a card is drawn below the call it is about. */
    readonly stands: () => Promise<void>;
    /** Resolves once what the turn drew is on disk, before the agent is answered on it. */
    readonly written: () => Promise<void>;
    readonly verdicts: GateNotes;
    readonly commands: CommandNotes;
}

const leftIn = (notes: readonly unknown[]): Map<string, LeftCommand> => {
    const left = new Map<string, LeftCommand>();
    for (const note of notes) {
        const wrapped = WrappedNoteSchema.safeParse(note).data;
        if (wrapped !== undefined) {
            left.set(wrapped.wrapped, { said: wrapped.said, ...opt("cwd", wrapped.cwd), allowed: false });
        }
        const allowed = LetNoteSchema.safeParse(note).data?.let;
        const handed = HandedNoteSchema.safeParse(note).data;
        const id = allowed ?? handed?.handed;
        const command = id === undefined ? undefined : left.get(id);
        if (id === undefined || command === undefined) {
            continue;
        }
        if (allowed !== undefined) {
            left.set(id, { ...command, allowed: true });
        } else if (handed?.to === undefined) {
            left.delete(id);
        } else {
            left.set(id, { ...command, to: handed.to });
        }
    }
    return left;
};

export const heldHooks = (held: HeldRun, key: string): HeldHooks => {
    const left = leftIn(held.takeover?.notes ?? []);
    return {
        key,
        stands: () => held.pastPlayed,
        written: () => held.written(),
        verdicts: gateNotesOf(held),
        commands: {
            wrapped: (id, { said, cwd }) => held.note({ wrapped: id, said, ...opt("cwd", cwd) } satisfies z.infer<typeof WrappedNoteSchema>),
            allowed: (id) => held.note({ let: id } satisfies z.infer<typeof LetNoteSchema>),
            handed: (id, to) => held.note({ handed: id, ...opt("to", to) } satisfies z.infer<typeof HandedNoteSchema>),
            left: (id) => {
                const command = left.get(id);
                left.delete(id);
                return command;
            },
        },
    };
};

/** The turns whose calls carry a key, by that key. */
export interface MarkedTurns<T> {
    /** A key for a turn this daemon is about to start the agent of. */
    readonly mint: () => string;
    /** The key is one of those, and its turn is not registered yet: its agent is still being opened. */
    readonly opening: (key: string) => boolean;
    readonly register: (key: string, turn: T) => () => void;
    /** The turn, once it is here; undefined where it is over or does not come. */
    readonly of: (key: string) => Promise<T | undefined>;
    /** Lets everything that waits go on without its turn. */
    readonly close: () => void;
}

export const createMarkedTurns = <T>(withinMs = COMES_WITHIN_MS): MarkedTurns<T> => {
    const live = new Map<string, T>();
    const opened = new Set<string>();
    // The turns that are over here. Their agents are ended, and a last call of one has nobody to be checked by.
    const over = new Set<string>();
    const waiting = new Map<string, (() => void)[]>();
    const come = (key: string): void => {
        for (const go of waiting.get(key) ?? []) {
            go();
        }
        waiting.delete(key);
    };
    return {
        mint: () => {
            const key = randomUUID();
            opened.add(key);
            return key;
        },
        opening: (key) => opened.has(key),
        register: (key, turn) => {
            opened.delete(key);
            live.set(key, turn);
            come(key);
            return () => {
                live.delete(key);
                over.add(key);
            };
        },
        of: async (key) => {
            if (!live.has(key) && !over.has(key)) {
                await within(new Promise<void>((resolve) => waiting.set(key, [...(waiting.get(key) ?? []), resolve])), withinMs, undefined, { unref: true });
            }
            return live.get(key);
        },
        close: () => {
            for (const key of waiting.keys()) {
                come(key);
            }
        },
    };
};
