import { withoutResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { spokenByPerson } from "@intentic/sandbox-contract/schemas/speaker";
import type { DomainEventMap } from "../../../../seams/domain-events.js";
import type { TurnInput } from "../../../../seams/turn-starter.js";
import { opt } from "../../../../opt.js";
import { MAIN_MOVED_SOURCE } from "@intentic/sandbox-contract/events/agent-ui";
import { TURN_CHECKS_SOURCE } from "../../turn-checks.js";

// What a settled turn ended on and how the bus hears of it (turn-runs.ts publishes it as `run.settled`).

const lastProse = (rows: readonly TranscriptRow[]): string =>
    rows.findLast((row) => row.role === "assistant" && row.text.trim() !== "")?.text.trim() ?? "";

// What a turn ended on, as its parent reads it. Where something was said back as it stopped (a notice row: the
// end-of-turn checks, or a main line its branch no longer rebased onto), the turn ended more than once: its report, then
// its answer to each. The answer alone used to stand as the whole report, and six children's reports reached their
// parent as replies to findings that were their siblings' (2026-10-17). The report leads; each answer follows it, named
// for what it answers.
const SAID_AT_STOP = new Map([
    [TURN_CHECKS_SOURCE, "On the end-of-turn checks"],
    [MAIN_MOVED_SOURCE, "On the main line that moved"],
]);

export const closingOf = (rows: readonly TranscriptRow[]): string => {
    const said = rows.flatMap((row, index) => {
        const label = row.role === "notice" ? SAID_AT_STOP.get(row.agentNotice?.source ?? "") : undefined;
        return label === undefined ? [] : [{ index, label }];
    });
    const last = lastProse(rows);
    const first = said[0];
    if (first === undefined) {
        return last;
    }
    const report = lastProse(rows.slice(0, first.index));
    const answers = said.flatMap(({ index, label }, at) => {
        const answer = lastProse(rows.slice(index + 1, said[at + 1]?.index));
        return answer === "" ? [] : [`${label}: ${answer}`];
    });
    if (report === "") {
        return last;
    }
    return [report, ...answers].join("\n\n");
};

type Asked = Pick<TurnInput, "actor" | "speaker" | "errand" | "prompt" | "agent" | "harness">;

// What people wrote to the turn, oldest first. One the sandbox sent again carries its message without drawing it twice, so
// there the words are the ones it was sent with.
const saidIn = (input: Asked, rows: readonly TranscriptRow[]): string | undefined => {
    const own = ({ speaker, errand }: Pick<Asked, "speaker" | "errand"> | Pick<TranscriptRow, "speaker" | "errand">): boolean => spokenByPerson(speaker) && errand === undefined;
    const written = rows.filter((row) => row.role === "user" && own(row)).map(({ text }) => text);
    // A resumed turn can receive a second message. Its original answer still belongs first, without the restart note.
    if (own(input)) {
        const opening = withoutResumeNote(input.prompt);
        if (written.length === 0 || (opening !== input.prompt && rows[0]?.role === "notice")) {
            written.unshift(opening);
        }
    }
    const words = written.join("\n\n").trim();
    return words === "" ? undefined : words;
};

// What the bus hears of a run that settled: who asked, in what words, how it ended, and what it ended on.
export const settledOf = (
    input: Asked & { readonly conversationId: string },
    rows: readonly TranscriptRow[],
    ended: { readonly run: string; readonly failure: string | undefined; readonly code?: string | undefined; readonly stopped: boolean; readonly rerun: { readonly at?: number } | undefined },
): DomainEventMap["run.settled"] => ({
    conversationId: input.conversationId,
    run: ended.run,
    actor: input.actor,
    speaker: input.speaker,
    ...opt("errand", input.errand),
    ...opt("said", saidIn(input, rows)),
    failure: ended.failure,
    ...opt("code", ended.code),
    ...opt("ranOn", input.agent === undefined || input.harness === undefined ? undefined : { provider: input.agent, harness: input.harness }),
    closing: closingOf(rows),
    ...opt("worked", rows.some((row) => (row.tools?.length ?? 0) > 0) ? true : undefined),
    ...opt("stopped", ended.stopped ? true : undefined),
    ...opt("rerun", ended.rerun),
});
