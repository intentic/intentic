import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { sandboxFollowUpPrompt, sandboxNotePrompt, sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { DEMO_USER } from "../../world/account";
import { LAPTOP_SANDBOX } from "../../world/sandboxRegistry";

// A CONVERSATION ANOTHER SANDBOX DRIVES: the research desk's running task (daemon/s2s/s2sTasks.ts, whose line on the
// Contacts page opens this chat), its follow-ups, the owner's own words among them, and a note queued from the owner's
// laptop. Each is stored as the daemon stores it, a prompt with its message id, and the chat draws it as that sandbox's
// words (sandbox-words.ts asSandboxWords, NoticeArrival.vue). Dev builds only, beside the specimen.
export const CONTACT_TASK_CHAT_ID = `link-carrier-delays`;

const MINUTE = 60_000;
const RESEARCH = { label: `research-desk`, address: `research-7f2.intentic.app` };
const speaker = { kind: `program`, token: `research-desk (contact)` } as const;

const TASK = [
    `Summarise last week's carrier delays for our weekly digest.`,
    ``,
    `- Source: \`orders/shipments.csv\`, the \`delivered_at\` and \`promised_at\` columns`,
    `- One table, a row per carrier: parcels, late parcels, median days late`,
    `- Two sentences on what changed since the week before`,
    ``,
    `Leave out anything that names a customer.`,
].join(`\n`);

const FOLLOW_UP = [
    `I read the draft into our digest template: the format works, keep it. Three things from the reader's side:`,
    `1. **Sort by late share**, not by parcels. The worst carrier has to be the first row.`,
    `2. \`median_days_late\` counts the parcels that came on time as zero. Take the median over the late ones only.`,
    `3. "Weather" is not a cause we can print. Say which depot, or leave it out.`,
    ``,
    `When it is good, send it with \`contacts send\` from your turn.`,
].join(`\n`);

export const contactTaskTranscript = (now: number) => ({
    sessionId: `ses_01j9contacttask`,
    provider: `claude` as const,
    harness: `claude-code` as const,
    account: `acc_claude_demo`,
    messages: [
        {
            role: `user`,
            text: sandboxTaskPrompt({ ...RESEARCH, task: TASK, hops: 0, replyTo: `research-desk` }),
            messageId: `contact-rq-carrier-delays`,
            sentAt: now - 120 * MINUTE,
            speaker,
        },
        {
            role: `assistant`,
            text: `The table covers 1,204 parcels over four carriers. Late deliveries rose from 6.1% to 8.4%, nearly all of it on one lane.\n\n| Carrier | Parcels | Late | Median days late |\n| --- | --- | --- | --- |\n| Northway | 611 | 38 | 0 |\n| Swiftpost | 402 | 51 | 0 |\n| Halden | 191 | 12 | 0 |`,
        },
        {
            role: `user`,
            text: sandboxFollowUpPrompt(RESEARCH, FOLLOW_UP),
            messageId: `contact-rq-carrier-delays-2`,
            sentAt: now - 64 * MINUTE,
            speaker,
        },
        {
            role: `assistant`,
            text: `Sorted by late share, and the median now counts late parcels only: Swiftpost leads at 12.7%, two days late in the median. The cause names the Leipzig depot, where 44 of its 51 late parcels stood.`,
        },
        {
            role: `user`,
            text: `Round the shares to whole percent, that is how we print them.`,
            messageId: `owner-1`,
            sentAt: now - 30 * MINUTE,
            speaker: { kind: `person`, email: DEMO_USER.email },
        },
        { role: `assistant`, text: `Rounded: 13%, 6% and 6%.` },
        // Said into the running turn, so its row names no speaker: what a steer of another agent's records.
        {
            role: `user`,
            text: sandboxNotePrompt({
                sandbox: LAPTOP_SANDBOX.name,
                from: { person: DEMO_USER.email },
                text: ``,
                files: 2,
                thread: `t-depots`,
                message: `m-depots`,
                why: `named`,
            }),
            messageId: `note-1`,
            sentAt: now - 12 * MINUTE,
        },
        { role: `assistant`, text: `Took the two depot exports; the Leipzig count holds.` },
    ] satisfies TranscriptRow[],
});

export const contactTaskCard = (now: number): AgentSummary => ({
    id: CONTACT_TASK_CHAT_ID,
    startIn: `intentic`,
    title: `Carrier delay summary for the weekly digest`,
    status: `ready`,
    provider: `claude`,
    harness: `claude-code`,
    model: `claude-opus-5-5`,
    account: `acc_claude_demo`,
    branch: `agent/carrier-delays`,
    base: `4f1c8ab`,
    autoLand: false,
    costUsd: 0.62,
    inputTokens: 41_000,
    outputTokens: 3_900,
    updatedAt: now - 4 * MINUTE,
    seenAt: now - 4 * MINUTE,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    turns: 4,
    toolUses: 9,
});
