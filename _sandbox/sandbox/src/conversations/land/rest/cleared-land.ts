import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import { type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";
import { landMarksOf } from "../../registry/land-marks.js";
import { landByHandLeased, type LandByHandDeps } from "../land-by-hand.js";
import { landsLater, unlandable } from "./land-rest.js";
import { landUnpressed } from "./land-unpressed.js";

// A LAND REFUSED OVER UNCOMMITTED EDITS, RUN AGAIN ONCE THEY ARE GONE. No rebase reaches such a refusal, so it is never
// handed back to its conversation (settle/resolve-conflict.ts); what clears it is the edits being saved or taken out,
// which the standing probe sees (standing.ts refusalOf) and the card then says as `ready`. Until 2026-12-29 that was all
// that happened: the turn's one automatic land was spent, so a card that left Attention by itself asked for Accept in a
// sandbox that accepts everything by itself, and the press then met a clash its conversation could have settled minutes
// before. Now a standing that clears lands the work as the close would have, where the rules land it at all.

/** Whether the refusal on this record has lost its premise: what refused the land is gone, and its work still waits. */
const cleared = (services: Pick<LandByHandDeps, "agents">, entry: IsolatedAgent): boolean =>
    entry.archivedAt === undefined && (entry.landing.conflicts?.length ?? 0) > 0 && services.agents.standingOf(entry.id) === "ready";

// What a refusal was about, and against which commits: one that comes back the same was not cleared by anything.
const refusalOf = (entry: IsolatedAgent | undefined): string => JSON.stringify([entry?.landing.conflicts ?? [], landMarksOf(entry).clashed ?? []]);

export interface ClearedLands {
    /** Lands every conversation whose refusal has cleared; answers once those lands are over. */
    readonly sweep: () => Promise<void>;
}

export const clearedLands = (services: LandByHandDeps, land: typeof landByHandLeased = landByHandLeased): ClearedLands => {
    const landing = new Set<string>();
    // The refusals already answered, by the record's own list, which every land replaces: one the rules hold is asked of
    // them once, and one that broke or came back the same waits for a person rather than going round.
    const answered = new WeakSet<readonly LandConflict[]>();
    const answer = (entry: IsolatedAgent | undefined): void => {
        if (entry?.landing.conflicts !== undefined) {
            answered.add(entry.landing.conflicts);
        }
    };
    const isolated = (id: string): IsolatedAgent | undefined => {
        const entry = services.agents.entry(id);
        return entry !== undefined && isIsolated(entry) ? entry : undefined;
    };
    const landAgain = async (entry: IsolatedAgent): Promise<void> => {
        const { id } = entry;
        const before = refusalOf(entry);
        landing.add(id);
        answer(entry);
        try {
            const landed = await landUnpressed(services, entry, { again: true, land });
            if (landed === undefined) {
                return;
            }
            services.logger.info(
                { conversationId: id, landed: landed.landed, changed: landed.changed },
                "agents: the edits that refused its land are gone, and it ran again",
            );
            const after = isolated(id);
            if (!landed.landed && refusalOf(after) === before) {
                answer(after);
            }
        } catch (error) {
            services.logger.warn(
                { err: error, conversationId: id },
                "agents: a land whose refusal cleared could not run, the work waits on its branch",
            );
        } finally {
            landing.delete(id);
        }
    };
    // A turn or a wake to come lands it itself, and a card moves again when that ends, so those are left unanswered.
    const due = (id: string): IsolatedAgent[] => {
        const entry = landing.has(id) ? undefined : isolated(id);
        const conflicts = entry?.landing.conflicts;
        return entry === undefined ||
            conflicts === undefined ||
            answered.has(conflicts) ||
            !cleared(services, entry) ||
            landsLater(services, id) ||
            unlandable(services, id) !== undefined
            ? []
            : [entry];
    };
    return {
        sweep: async () => {
            await Promise.all(services.agents.ids().flatMap(due).map(landAgain));
        },
    };
};

/** Follows the board: a card that moved may be one whose refusal just cleared. Answers the stop. */
export const landOnceCleared = (services: LandByHandDeps): (() => void) => {
    const lands = clearedLands(services);
    return services.agents.onMoved((progressed) => {
        if (!progressed) {
            void lands.sweep();
        }
    });
};
