import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { DEMO_USER } from "../../world/account";
import { HOME_SANDBOXES, type HomeSandbox, type RecordedSandbox } from "./sandboxes";

// ONE REQUEST, WORKED ON IN TWO OTHER SANDBOXES: what the personal assistant handed to the shop and to research
// (personal.ts `history`). Each has both of its ends here, as the daemons would hold them: the assistant's own record of
// the task (system.subagents), and in the sandbox doing it, the conversation on its board with what was said in it.

const MINUTE = 60_000;
export const HANDED_ON_AGO = 26 * MINUTE;
const PERSONAL_CONTACT = { label: `Personal`, address: `personal.intentic.app` };

interface Handed {
    readonly id: string;
    readonly task: string;
    readonly title: string;
    readonly status: SubagentSession[`status`];
    readonly summary?: string;
    readonly workers: { readonly working: number; readonly started: number };
    readonly card: Pick<AgentSummary, `status`> & Partial<AgentSummary>;
    readonly said: readonly TranscriptRow[];
}

const HANDED: Partial<Record<RecordedSandbox, Handed>> = {
    shop: {
        id: `link-shop-french`,
        task: `Add French to the shop: every page a customer sees, the checkout and the order emails. Prices stay in euro. Keep the product names as they are.`,
        title: `Add French to the shop`,
        status: `running`,
        workers: { working: 3, started: 4 },
        card: { status: `running`, activity: { tool: `Bash`, target: `pnpm test web/src/i18n` }, subagents: { running: 3, total: 4 } },
        said: [
            {
                role: `assistant`,
                text: `Three subagents are on it: one a page group, one on the order emails, one checking lengths in the checkout's narrow columns.`,
            },
            { role: `assistant`, text: `The catalogue and the product pages read in French now, 214 texts. The checkout is next.` },
        ],
    },
    research: {
        id: `link-research-wholesalers`,
        task: `Find three wholesalers in France that sell linen by the roll and take orders under €2,000. For each: price a metre, delivery time, minimum order.`,
        title: `French linen wholesalers`,
        status: `blocked`,
        summary: `Two in France fit. A third in Belgium is cheaper: does it count?`,
        workers: { working: 0, started: 2 },
        card: {
            status: `awaiting`,
            attention: { plan: false, question: true, permission: false, capability: false, credential: false, conflict: false },
        },
        said: [
            {
                role: `assistant`,
                text: `Two fit: **Lin de Caux** at €11.40 a metre and **Tissage du Nord** at €12.10. A third, in Belgium, is cheaper at €9.80. Does it count?`,
            },
        ],
    },
};

/** What the personal assistant's own sandbox holds of the work it handed on. */
export const handedOnSessions = (sandbox: HomeSandbox, now: number): SubagentSession[] =>
    sandbox === `personal`
        ? (Object.keys(HANDED) as RecordedSandbox[]).flatMap((box) => {
              const handed = HANDED[box];
              return handed === undefined
                  ? []
                  : [
                        {
                            id: handed.id,
                            kind: `linked` as const,
                            conversationId: homeConversationId(DEMO_USER.email),
                            description: handed.title,
                            status: handed.status,
                            startedAt: now - HANDED_ON_AGO + MINUTE,
                            activityAt: now - MINUTE,
                            ...(handed.summary === undefined ? {} : { summary: handed.summary }),
                            linked: {
                                link: `contact:${box}`,
                                contact: `demo-contact-${box}`,
                                sandbox: box === `shop` ? `Shop` : `Research`,
                                sandboxId: HOME_SANDBOXES[box].id,
                                conversationId: handed.id,
                                workers: handed.workers,
                            },
                        },
                    ];
          })
        : [];

/** The conversation doing it, on the board of the sandbox it was handed to. */
export const handedOnCards = (sandbox: HomeSandbox, now: number): AgentSummary[] => {
    const handed = Object.hasOwn(HANDED, sandbox) ? HANDED[sandbox as RecordedSandbox] : undefined;
    return handed === undefined
        ? []
        : [
              {
                  id: handed.id,
                  title: handed.title,
                  sessionId: `ses_${handed.id}`,
                  provider: `claude`,
                  harness: `claude-code`,
                  model: `claude-opus-5`,
                  effort: `high`,
                  account: `acc_claude_demo`,
                  branch: `agent/${handed.id}`,
                  base: `4f1c8ab`,
                  turns: 1,
                  updatedAt: now - MINUTE,
                  startedAt: now - HANDED_ON_AGO + MINUTE,
                  attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
                  ...handed.card,
              },
          ];
};

/** What was said in it, read from the sandbox it runs in. */
export const handedOnTranscript = (id: string, now: number): TranscriptRow[] | undefined => {
    const handed = Object.values(HANDED).find((each) => each.id === id);
    return handed === undefined
        ? undefined
        : [
              {
                  role: `user`,
                  text: sandboxTaskPrompt({ ...PERSONAL_CONTACT, task: handed.task, hops: 0, replyTo: `personal` }),
                  messageId: `contact-${id}`,
                  sentAt: now - HANDED_ON_AGO + MINUTE,
                  speaker: { kind: `program`, token: `Personal (contact)` },
              },
              ...handed.said,
          ];
};
