// AN AGENT'S PRESS THAT WAS ALLOWED (2026-12-28). The editor's own actions are gated on a person's bearer inside their
// handlers (owner-gates.ts), which an agent's request never carries. Once the gate in front of them (manage/manage-gate.ts)
// has let one such request through, on the owner's guardrails or a person's yes, it is marked here, and the handler's gate
// passes that request and no other: the mark is this request's own headers object, held in memory, so nothing a caller can
// write in a request makes one.
const pressed = new WeakMap<Headers, string>();

/** Marks a request as an allowed press of the conversation's. */
export const markPressed = (headers: Headers, conversationId: string): void => {
    pressed.set(headers, conversationId);
};

/** The conversation whose allowed press this request is; undefined for every other request. */
export const pressedBy = (headers: Headers): string | undefined => pressed.get(headers);
