import type { FootPart } from "../models/conversations/session/waiting/chatFoot";

const textsOf = (part: FootPart): readonly string[] => {
    switch (part.kind) {
        case `sending`:
            return [part.words.text];
        case `unsent`:
            return [part.entry.text];
        case `held`:
            return part.messages.map(({ text }) => text);
        case `booked`:
            return part.group.messages.map(({ text }) => text);
    }
};

/** The words standing at a chat's foot, top to bottom, each with why it stands there. */
export const footWords = (parts: readonly FootPart[]): [string, FootPart["kind"]][] =>
    parts.flatMap((part) => textsOf(part).map((text): [string, FootPart["kind"]] => [text, part.kind]));
