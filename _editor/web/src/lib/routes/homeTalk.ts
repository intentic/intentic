import type { LocationQuery, LocationQueryRaw } from "vue-router";

// HOME HAS TWO FACES (2026-12-26): its room, which is what the person asked for and how each of those stands
// (features/home/room/HomeRoom.vue), and a conversation read whole: the assistant's own, or the one doing a piece of the
// work, in this sandbox or another. The address says which, so Back and a reload both keep it, and the room is the bare
// address: it is where Home opens.

const TALK_QUERY = `talk`;
// Between the sandbox a conversation lives in and its id; neither ever holds one.
const BETWEEN = `~`;

/** A conversation Home shows whole. */
export interface HomeTalk {
    /** Which one; undefined for the assistant's own. */
    readonly conversationId: string | undefined;
    /** The sandbox it lives in, when that is not the one Home is on. */
    readonly sandboxId: string | undefined;
}

/** The conversation a Home address shows; undefined for its room. */
export const homeTalkOf = (query: LocationQuery): HomeTalk | undefined => {
    const asked = query[TALK_QUERY];
    if (asked === undefined || Array.isArray(asked)) {
        return undefined;
    }
    const [sandboxId, conversationId] = (asked ?? ``).includes(BETWEEN) ? (asked ?? ``).split(BETWEEN) : [undefined, asked ?? undefined];
    return {
        conversationId: conversationId === `` ? undefined : conversationId,
        sandboxId: sandboxId === `` ? undefined : sandboxId,
    };
};

/** The query that shows a conversation, the assistant's own when none is named. */
export const homeTalkQuery = (talk: Partial<HomeTalk> = {}): LocationQueryRaw => ({
    [TALK_QUERY]: talk.sandboxId === undefined ? (talk.conversationId ?? ``) : `${talk.sandboxId}${BETWEEN}${talk.conversationId ?? ``}`,
});
