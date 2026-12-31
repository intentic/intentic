import type { VisitorChat, VisitorSummary } from "../wire";

/* WHO HAS A VISITOR'S CHAT, as the conversation says it over its composer, and the one press that changes it. */

export type Standing =
    /** The agent is at it now. */
    | `writing`
    /** It was the agent's and it could not answer. */
    | `failed`
    /** A message waits on a person, and the agent takes it at a moment that is set. */
    | `counting`
    /** The next message is a person's to answer. */
    | `person`
    /** The agent answers whatever they write. */
    | `agent`;

export const standingOf = ({ writing, failed, waiting, agentAt, answers }: Pick<VisitorSummary, `writing` | `failed` | `waiting` | `agentAt` | `answers`>): Standing => {
    if (writing) {
        return `writing`;
    }
    if (failed && waiting) {
        return `failed`;
    }
    return waiting && agentAt !== undefined ? `counting` : answers;
};

/** What the press beside it does: the agent off this chat, or on it. */
export const pressFor = { writing: `take`, failed: `hand`, counting: `take`, person: `hand`, agent: `take` } as const satisfies Record<Standing, `take` | `hand`>;

/** What is left until `at`, as a countdown reads: "0:42", "12:05". */
export const countdown = (at: number, now: number): string => {
    const seconds = Math.max(0, Math.ceil((at - now) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, `0`)}`;
};

export interface DrawnMessage {
    readonly seq: number;
    readonly at: number;
    readonly text: string;
    readonly from: VisitorChat[`messages`][number][`from`];
    readonly by: string | undefined;
    /** It opens a run by the same writer, which names who. */
    readonly opens: boolean;
    /** The first of its day, which a heading over it names. */
    readonly day: boolean;
}

const dayOf = (at: number): string => new Date(at).toDateString();

/** The conversation as it is drawn: whose run each message is in, and where a day turns. */
export const drawn = (messages: VisitorChat[`messages`]): DrawnMessage[] =>
    messages.map(({ seq, at, text, from, by }, index) => {
        const before = messages[index - 1];
        const day = before === undefined || dayOf(before.at) !== dayOf(at);
        return { seq, at, text, from, by, day, opens: day || before?.from !== from || before?.by !== by };
    });
