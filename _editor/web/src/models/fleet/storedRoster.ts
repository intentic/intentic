import { type AgentSummary, AgentSummarySchema } from "@intentic/sandbox-contract/schemas/agents";
import { z } from "zod";
import { rosterKey, storedValue, storeValue } from "../../app/storage/browserStorage";

// THE LAST ROSTER THIS BROWSER HEARD, kept per sandbox for the next start: the board paints it at once and the stream
// replaces it when it answers, the way a restored query cache paints the rest of the app. Without it a phone's first
// screen waited on the whole connection (session, sandbox list, the stream's first frame) before drawing a single card.
// Written when the page is hidden, which is the last moment a phone is sure to give; only a roster the stream actually
// sent is written, never one restored from here, and never across a build, whose summaries may be shaped differently.
// The account's (app/storage/browserStorage.ts `rosterKey`): another account opening the same sandbox paints its own.
// Past this, a roster is not worth a synchronous write on the way out; the next start simply waits for the stream.
const ROSTER_MAX_CHARS = 1_000_000;
// The stamp is read first, so a record from another build is turned away before its agents are parsed at all.
const StoredStamp = z.object({ build: z.string() });
const StoredAgents = z.object({ agents: z.array(AgentSummarySchema) });

// Undefined when nothing usable is stored, which is not the same as a stored empty roster: a sandbox remembered with no
// sessions in it is known to have none, while one never stored here is not known at all (rosterKnown).
export const readStoredRoster = (sandboxId: string | undefined, build: string): AgentSummary[] | undefined => {
    if (sandboxId === undefined) {
        return undefined;
    }
    try {
        // Only writeStoredRoster writes this key; a record from another build is refused
        // by its build stamp before its agents are read, and a record that is not this shape is no roster at all.
        const stored: unknown = JSON.parse(storedValue(rosterKey(sandboxId)) ?? `null`);
        if (StoredStamp.safeParse(stored).data?.build !== build) {
            return undefined;
        }
        return StoredAgents.safeParse(stored).data?.agents;
        // allow(silent-catch): Unreadable storage discards only the cached roster; the live stream remains authoritative.
    } catch {
        return undefined;
    }
};

export const writeStoredRoster = (sandboxId: string, build: string, agents: readonly AgentSummary[]): void => {
    // A full or refused storage costs the next start its early board, nothing else (the kit drops the write).
    const json = JSON.stringify({ build, agents });
    if (json.length <= ROSTER_MAX_CHARS) {
        storeValue(rosterKey(sandboxId), json);
    }
};
