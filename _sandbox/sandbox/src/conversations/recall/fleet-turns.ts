import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { errandOfPrompt } from "@intentic/sandbox-contract/events/errands";
import { oneLine } from "@intentic/base/one-line";
import { present } from "../../opt.js";

// WHAT WAS ASKED AND WHAT ANSWERED IT, turn by turn, for `agents show`. A conversation's last reply is often not its
// report: of 83 chats opened as a follow-up to another (2026-12-29), the sandbox had opened the last turn of the one
// followed in 18, and one of those closed on a rebase with its audit three replies up. So a request keeps the reply that
// closed it, and a turn the sandbox opened says what it was for.

export interface FleetTurnReply {
    readonly at: number;
    readonly text: string;
    // How long the reply is in the record, where `text` is only its head.
    readonly chars?: number;
}

export interface FleetTurn {
    // The opening message's position in the record, what `--message` takes; so is a reply's.
    readonly at: number;
    readonly asked: string;
    // What the sandbox opened it for (a land conflict, a CI fix, a job that ended). Absent on a request.
    readonly sandbox?: string;
    // The conversation or the program whose request it was; absent for a person's, and where the record does not say.
    readonly from?: string;
    // What was asked into the running turn, after its opening.
    readonly also?: readonly string[];
    readonly reply?: FleetTurnReply;
    // Turns left out between the one before and this one.
    readonly skipped?: number;
}

const ASKED_CHARS = 400;
const SANDBOX_CHARS = 160;
// The newest request's reply is where the work stands; an earlier one says what it came to, and its number leads to the rest.
const LATEST_REPLY_CHARS = 4_000;
const EARLIER_REPLY_CHARS = 800;
const SANDBOX_REPLY_CHARS = 240;
// The request that set the task is always kept, then the newest of each kind.
const REQUESTS_KEPT = 5;
const SANDBOX_TURNS_KEPT = 2;
const ALSO_KEPT = 3;

// Who opened a turn. A composed errand is the sandbox's words whoever is named as sending it (schemas/speaker.ts).
const openedBy = (row: TranscriptRow): Pick<FleetTurn, "sandbox" | "from"> => {
    const errand = row.errand ?? errandOfPrompt(row.text);
    if (errand !== undefined) {
        return { sandbox: errand };
    }
    const { speaker } = row;
    switch (speaker?.kind) {
        case "sandbox":
            return { sandbox: speaker.source ?? "its own message" };
        case "agent":
            return { from: speaker.conversationId };
        case "program":
            return { from: speaker.token };
        default:
            return {};
    }
};

const said = (row: TranscriptRow): boolean => row.text.trim() !== "";

interface OpenTurn extends Pick<FleetTurn, "sandbox" | "from"> {
    readonly at: number;
    readonly opening: TranscriptRow;
    readonly also: string[];
    reply?: { readonly at: number; readonly text: string };
}

// A message sent into a running turn carries that turn's run, and belongs to it: it opens none.
const turnsIn = (rows: readonly TranscriptRow[]): readonly OpenTurn[] => {
    const turns: OpenTurn[] = [];
    let run: string | undefined;
    for (const [at, row] of rows.entries()) {
        const turn = turns.at(-1);
        if (row.role === "user" && said(row)) {
            const by = openedBy(row);
            if (turn === undefined || row.run === undefined || row.run !== run) {
                turns.push({ at, opening: row, also: [], ...by });
            } else if (by.sandbox === undefined) {
                turn.also.push(oneLine(row.text, ASKED_CHARS));
            }
        } else if (row.role === "assistant" && said(row) && turn !== undefined) {
            turn.reply = { at, text: row.text.trim() };
        }
        run = row.run ?? run;
    }
    return turns;
};

// A reply's head with its line breaks kept: whole lines, then the line the limit falls in, cut as one.
const headOf = (text: string, max: number): string => {
    if (text.length <= max) {
        return text;
    }
    const last = text.lastIndexOf("\n", max - 2) + 1;
    return `${text.slice(0, last)}${oneLine(text.slice(last), max - last)}`;
};

const replyOf = ({ reply, sandbox }: OpenTurn, latest: boolean): FleetTurnReply | undefined => {
    if (reply === undefined) {
        return undefined;
    }
    const { at, text } = reply;
    const max = sandbox !== undefined ? SANDBOX_REPLY_CHARS : latest ? LATEST_REPLY_CHARS : EARLIER_REPLY_CHARS;
    const shown = sandbox === undefined ? headOf(text, max) : oneLine(text, max);
    return { at, text: shown, ...present({ chars: text.length > max ? text.length : undefined }) };
};

/** The turns worth reading first: the one that set the task, the newest requests, and the sandbox's own last few. */
export const fleetTurns = (rows: readonly TranscriptRow[]): readonly FleetTurn[] => {
    const turns = turnsIn(rows);
    const requests = turns.filter((turn) => turn.sandbox === undefined);
    const kept = new Set([
        ...turns.slice(0, 1),
        ...requests.slice(0, 1),
        ...requests.slice(-REQUESTS_KEPT),
        ...turns.filter((turn) => turn.sandbox !== undefined).slice(-SANDBOX_TURNS_KEPT),
    ]);
    const latest = requests.at(-1);
    let before = -1;
    return turns.flatMap((turn, index): FleetTurn[] => {
        if (!kept.has(turn)) {
            return [];
        }
        const skipped = index - before - 1;
        before = index;
        return [
            {
                at: turn.at,
                asked: oneLine(turn.opening.text, turn.sandbox === undefined ? ASKED_CHARS : SANDBOX_CHARS),
                ...present({
                    sandbox: turn.sandbox,
                    from: turn.from,
                    also: turn.also.length === 0 ? undefined : turn.also.slice(-ALSO_KEPT),
                    reply: replyOf(turn, turn === latest),
                    skipped: skipped > 0 ? skipped : undefined,
                }),
            },
        ];
    });
};
