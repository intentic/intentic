import type { OpenChat } from "../cardView";
import { type ChatLanes, steadyLanes } from "../laneOrder";

// While the reader's pointer is on the list, a card must not move under it: opening a chat re-sorted the list, and the
// next press on the same spot opened a different chat.
const lanes = (attention: string, active = ``): ChatLanes => {
    // SAFETY: steadyLanes reads nothing of a row but its conversation's id.
    const rows = (ids: string): OpenChat[] => [...ids].map((conversationId) => ({ conversation: { conversationId }, agent: undefined }) as unknown as OpenChat);
    return { attention: rows(attention), active: rows(active), finished: [] };
};

test(`holds a lane in the order it was drawn: one that left goes, one that joined waits at the foot`, () => {
    const fresh = lanes(`ca`, `db`);
    expect(steadyLanes(fresh, undefined)).toBe(fresh);
    expect(steadyLanes(lanes(`bac`), lanes(`abc`))).toEqual(lanes(`abc`));
    expect(steadyLanes(fresh, lanes(`ab`, `cd`))).toEqual(lanes(`ac`, `db`));
});
