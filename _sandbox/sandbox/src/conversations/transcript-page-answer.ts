import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { gateAskOn, gateCardOf, withGateNeed } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { turnRunOf } from "./actor/conversation-holdings.js";
import type { PersistedAgent } from "./registry/agents-store.js";

// A recorded row whose card a gate's need stands behind, as that need stands now: the answer may have come after its turn
// was recorded (guard/queue/queued-asks.ts).
const askedRow = async (services: Pick<Services, "needs">, row: TranscriptRow): Promise<TranscriptRow> => {
    const ask = gateAskOn(row);
    return ask === undefined ? row : withGateNeed(row, await services.needs.get(ask));
};

// The gates' cards still waiting in the record, by request id: not the ones the running turn draws, which a reader has by
// attaching. The newest page reaches back to them, since a reader opens on that page and answers what it holds: on
// 2026-12-28 a chat called "Needs you" opened on turns with nothing to answer, its card a scroll above.
const waitingCards = async (services: Pick<Services, "needs" | "conversations">, conversationId: string): Promise<string[]> => {
    const run = turnRunOf(services.conversations, conversationId);
    const drawn = new Set(run === undefined || run.done ? [] : run.rows.map(gateAskOn));
    return (await services.needs.list({ conversationId, open: true })).filter((need) => gateCardOf(need) !== undefined && !drawn.has(need.id)).map(({ id }) => id);
};

// One page of a conversation's record as `agents.transcript` answers it: newest turns first, walking back on each
// `before`, not the whole conversation every time. With `after` (and no `before`), only what the record gained past the
// reader's cursor, when it still runs through it; otherwise the latest page, said not to be continuous, which the reader
// takes in place of its own.
export const transcriptPageAnswer = async (
    services: Pick<Services, "transcripts" | "conversations" | "needs">,
    agent: PersistedAgent,
    input: { readonly id: string; readonly before?: number | undefined; readonly turns?: number | undefined; readonly after?: number | undefined; readonly afterRow?: string | undefined },
) => {
    const forward = input.after !== undefined && input.before === undefined;
    const page = await services.transcripts.page(agent, {
        ...opt("before", input.before),
        ...opt("turns", input.turns),
        ...opt("after", forward ? input.after : undefined),
        ...opt("afterRow", forward ? input.afterRow : undefined),
        ...opt("reach", input.before === undefined ? await waitingCards(services, input.id) : undefined),
    });
    const answer = { messages: await Promise.all(page.rows.map((row) => askedRow(services, row))), from: page.from, more: page.more, through: page.through ?? page.from + page.rows.length };
    const prompt = page.prompt === undefined ? undefined : { ...page.prompt, row: await askedRow(services, page.prompt.row) };
    const context = prompt === undefined ? answer : { ...answer, prompt };
    // The run the record does not hold yet, so a reader knows to attach for the rest: one still going, or one finished
    // whose record write has not landed, whose stream ends once it has.
    const run = turnRunOf(services.conversations, input.id);
    const live = run !== undefined && (!run.done || run.onRecord === false) ? run.id : undefined;
    return { ...context, ...opt("continuous", forward ? page.continuous === true : undefined), ...opt("live", live) };
};
