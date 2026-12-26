import { type ChatMessage, foldsIntoTurn } from "../../conversations/transcript/transcript";

// WHAT A PERSON ASKED THEIR ASSISTANT FOR, one entry a message, with what became of it: the assistant's latest words on it
// and the work it set going (features/home/room/HomeRoom.vue). Read off the conversation's own record and never stored: the
// record already says who opened each turn, so which request a subagent works for is a question the record answers.
//
// A TURN BELONGS TO WHOEVER OPENED IT. A person's message opens a request. A turn a subagent's report or news opened goes on
// with the request that subagent was started for, whatever the person has asked since, so the words "French is in" land
// under the French request and not under the last thing said. A subagent belongs to the request its starting turn was on.

/** A subagent as this reading needs it: when it started, and what it was asked, for one whose request is not on record here. */
export interface StartedWork {
    readonly id: string;
    readonly startedAt: number;
    readonly words: string | undefined;
}

export interface HomeRequest {
    /** Stable for the request's life: the message's own id, or the subagent's where the message is not read here. */
    readonly id: string;
    readonly words: string;
    readonly files: number;
    readonly at: number | undefined;
    /** The assistant's latest words on it, as it wrote them. */
    readonly reply: string | undefined;
    /** Whether the newest turn is on this request: what a live turn is about. */
    readonly newest: boolean;
    /** The subagents started for it, in the order they started. */
    readonly work: readonly string[];
}

interface Draft {
    id: string;
    words: string;
    files: number;
    at: number | undefined;
    reply: string | undefined;
    work: string[];
}

const rowTime = (row: ChatMessage): number | undefined => row.sentAt ?? row.openedAt;
const rowKey = (row: ChatMessage): string => row.messageId ?? row.rowId ?? `row:${row.id}`;

/** The subagent whose report or news a row is; undefined for any other row. */
const subagentOf = (row: ChatMessage): string | undefined => (row.agentWords?.kind === `child` ? row.agentWords.from : row.childNews?.from);

/** Every request on record, oldest first. `rows` in their order, `work` in any. */
export const homeRequests = (rows: readonly ChatMessage[], work: readonly StartedWork[]): readonly HomeRequest[] => {
    const requests: Draft[] = [];
    const requestOf = new Map<string, Draft>();
    const waiting = work.toSorted((left, right) => left.startedAt - right.startedAt);
    let current: Draft | undefined;

    // Files every subagent started before `until` under the turn it started in, or as a request of its own while none is read.
    const file = (until: number): void => {
        while (waiting.length > 0 && waiting[0]!.startedAt < until) {
            const started = waiting.shift()!;
            let under = current;
            if (under === undefined) {
                under = { id: started.id, words: started.words ?? ``, files: 0, at: started.startedAt, reply: undefined, work: [] };
                requests.push(under);
            }
            under.work.push(started.id);
            requestOf.set(started.id, under);
        }
    };

    for (const row of rows) {
        const at = rowTime(row);
        if (at !== undefined) {
            file(at);
        }
        if (row.role === `user`) {
            // A bare "go on", or words the sandbox composed, carry on what is being talked about.
            if (current === undefined || !foldsIntoTurn(row)) {
                current = { id: rowKey(row), words: row.text, files: row.attachments?.length ?? 0, at, reply: undefined, work: [] };
                requests.push(current);
            }
            continue;
        }
        const subagent = subagentOf(row);
        if (subagent !== undefined) {
            current = requestOf.get(subagent) ?? current;
            continue;
        }
        if (row.role === `assistant` && row.text.trim() !== `` && current !== undefined) {
            current.reply = row.text;
        }
    }
    file(Number.POSITIVE_INFINITY);
    return requests.map((request) => ({ ...request, newest: request === current }));
};

/** How many finished requests stay in view under the ones still going. */
const FINISHED_SHOWN = 3;

/** The requests to show, oldest first: every one still open, and the newest few finished. `more` says others are left out. */
export const requestsShown = (requests: readonly HomeRequest[], open: (request: HomeRequest) => boolean): { readonly shown: readonly HomeRequest[]; readonly more: boolean } => {
    const finished = requests.filter((request) => !open(request));
    const kept = new Set(finished.slice(-FINISHED_SHOWN));
    const shown = requests.filter((request) => open(request) || kept.has(request));
    return { shown, more: shown.length < requests.length };
};
