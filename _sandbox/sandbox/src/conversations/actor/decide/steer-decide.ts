import type { TurnCheckpoint } from "../../../store/journals/turn-checkpoints.js";
import type { Decision } from "../conversation-decide.js";
import type { ConversationState } from "../conversation-state.js";
import { unchanged } from "./decision-parts.js";

// The boxes a turn's steers leave their checkpoints in, reserved as each is said and filled as its capture lands.

// Bounds runaway steering per conversation; a settling turn empties the boxes, this guards one that never does. Only
// ever bites at the tail, so it can't shift an earlier message's position.
const MAX_STEER_SLOTS = 200;

export const onSteerReserved = (state: ConversationState): Decision<number | undefined> => {
    const { next, slots } = state.steers;
    if (slots.length >= MAX_STEER_SLOTS) {
        return unchanged(state, undefined);
    }
    return unchanged({ ...state, steers: { next: next + 1, slots: [...slots, { id: next, checkpoint: undefined }] } }, next);
};

export const onSteerCaptured = (state: ConversationState, slot: number, checkpoint: TurnCheckpoint): Decision<undefined> => {
    const slots = state.steers.slots.map((box) => (box.id === slot ? { id: slot, checkpoint } : box));
    return unchanged({ ...state, steers: { ...state.steers, slots } }, undefined);
};
