import { opt } from "../../opt.js";
import type { SettleFlush } from "../actor/conversation-decide.js";
import type { PersistedAgent } from "../registry/agents-store.js";

// The entry a turn called back unsent leaves: as its `begin` found it, the turn uncounted, or, for one that opened the
// conversation, resting with nothing run in it. The pick it spent stands again, but for one made since.
export const unsentEntry = (entry: PersistedAgent, before: SettleFlush["before"], now: number): PersistedAgent => {
    const { sessionId: _named, typed: _sent, awaited: _awaited, ...rest } = entry;
    return {
        ...rest,
        ...opt("sessionId", before?.sessionId),
        ...opt("pick", entry.pick ?? before?.pick),
        ...opt("typed", before?.typed),
        ...opt("awaited", before?.awaited),
        profile: before?.profile ?? entry.profile,
        ending: before?.ending ?? { kind: "idle" },
        updatedAt: now,
    };
};
