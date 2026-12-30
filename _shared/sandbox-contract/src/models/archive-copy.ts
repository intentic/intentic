import type { AgentsArchive } from "../schemas/agents-list.js";
import type { AgentSummary } from "../schemas/agents.js";

// THE ARCHIVE AS A READER HOLDS IT, kept up by what changed since it was read (`agents.archived` with `since`). The daemon
// orders its answer by the rule below and a reader puts a changed card back by the same one, so the two hold the same list
// whichever way it got there.

/** Newest filed first; the id settles the cards one press filed together, which share the instant. */
export const byFiled = (a: Pick<AgentSummary, "id" | "archivedAt">, b: Pick<AgentSummary, "id" | "archivedAt">): number =>
    (b.archivedAt ?? 0) - (a.archivedAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The archive after `answer`, over the copy it was asked with: the answer's own cards where it is whole, else the held
 * ones with what changed laid over them and what left taken out. The very array held when nothing did, so a reader can tell.
 */
export const archiveAfter = <Card extends Pick<AgentSummary, "id" | "archivedAt">>(
    held: readonly Card[],
    answer: Pick<AgentsArchive, "since" | "gone"> & { readonly agents: readonly Card[] },
): readonly Card[] => {
    if (answer.since === undefined) {
        return answer.agents;
    }
    const gone = answer.gone ?? [];
    if (answer.agents.length === 0 && gone.length === 0) {
        return held;
    }
    const moved = new Set([...gone, ...answer.agents.map((card) => card.id)]);
    return mergedByFiled(
        held.filter((card) => !moved.has(card.id)),
        answer.agents,
    );
};

/** Two lists in that order as one. */
export const mergedByFiled = <Card extends Pick<AgentSummary, "id" | "archivedAt">>(
    left: readonly Card[],
    right: readonly Card[],
): readonly Card[] => {
    if (right.length === 0) {
        return left;
    }
    const merged: Card[] = [];
    let at = 0;
    for (const card of left) {
        for (let next = right[at]; next !== undefined && byFiled(next, card) < 0; next = right[at]) {
            merged.push(next);
            at += 1;
        }
        merged.push(card);
    }
    return at === right.length ? merged : [...merged, ...right.slice(at)];
};
