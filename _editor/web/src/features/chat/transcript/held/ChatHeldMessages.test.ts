import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { QueuedMessage, ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { computed, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import * as useSandboxOriginal from "../../../../client/sandbox/useSandbox";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { providerAccounts, translatorAccounts } from "../../../../models/providers/providerAccounts";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";

// A message the sandbox held stands as the prompt it was over one line: that it did not go out, why, and the presses
// that send it, book it or take it back. Which messages each press acts on is what a wrong answer here loses.

// A 16 GiB box a connected device can reshape, on a 64 GiB engine: room for the raise's 4 GiB step.
jest.doMock("../../../../models/sandbox/devices/useSelfResources", () => ({
    useSelfResources: () => ({
        slug: computed(() => `box`),
        current: computed(() => ({ memoryBytes: 16 * 1024 ** 3 })),
        engine: computed(() => ({ memoryBytes: 64 * 1024 ** 3, cpus: 8 })),
        reshapable: computed(() => true),
        applying: ref(false),
        failure: ref(undefined),
        apply: async () => undefined,
    }),
}));
// This conversation's own answer to the memory wall, as the roster carries it, and the writer its question calls.
const memoryPolicy = ref<`wait` | `resend` | undefined>();
const setBreakPolicy = jest.fn(async () => undefined);
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({
        agentById: () => (memoryPolicy.value === undefined ? undefined : { memoryPolicy: memoryPolicy.value }),
        setBreakPolicy,
        fleet: computed(() => []),
    }),
}));
jest.doMock("../../../../models/sandbox/useSandboxSettings", () => ({ useSandboxSettings: () => ({ settings: computed(() => undefined) }) }));
const realUseSandbox = useSandboxOriginal.useSandbox;
jest.doMock("../../../../client/sandbox/useSandbox", () => ({
    ...useSandboxOriginal,
    useSandbox: () => ({ ...realUseSandbox(), reachable: computed(() => true) }),
}));

const { default: ChatHeldMessages } = await import("./ChatHeldMessages.vue");

const mount = mounting();

const MEMORY: ChatMessage = {
    id: 3,
    role: `notice`,
    text: `Sandbox memory is low: 12.4 GiB of 18.0 GiB used. Your message is held: send it again to start anyway.`,
    noticeAction: `sandboxMemory`,
};
const STOPPED: ChatMessage = { id: 3, role: `notice`, text: `Stopped.` };
const SENT: ChatMessage[] = [
    { id: 1, role: `user`, text: `Give the sweep a summary card` },
    { id: 2, role: `assistant`, text: `Added the card.` },
];
const held = (over: Partial<QueuedMessage> = {}): QueuedMessage => ({ id: `m1`, text: `use the same icon`, voice: `person`, queuedAt: 1_000, revision: 2, ...over });
const chatHolding = (queue: Partial<ConversationQueue>, rows: ChatMessage[] = SENT): Conversation => {
    const chat = new Conversation(`c1`);
    chat.transcript.adopt(rows);
    chat.queue.value = { revision: 2, items: [held()], ...queue };
    return chat;
};

// The conversation drawn with the calls its presses make. `failureCode` is what the board's card reports about the last
// turn; `spentReopensAt` stands for its account reading spent, with that reopen (epoch s).
const draw = async (chat: Conversation, { failureCode, spentReopensAt }: { failureCode?: string; spentReopensAt?: number } = {}) => {
    const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
    const reschedule = jest.spyOn(chat.turn, `reschedule`).mockResolvedValue(true);
    const view = conversationView(
        computed(() => chat),
        failureCode === undefined ? undefined : () => ({ status: `error`, attention: NO_ATTENTION, failureCode, failure: `Refused.` }),
    );
    const element = mount(
        ChatHeldMessages,
        {},
        {
            provides: [provided(PANE_VIEW, spentReopensAt === undefined ? view : { ...view, spentReopensAt: computed(() => spentReopensAt) })],
            plugins: [(app) => app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }))],
        },
    );
    await nextTick();
    const presses = (label: string): HTMLButtonElement[] =>
        [...element.querySelectorAll<HTMLButtonElement>(`button`)].filter((button) => button.textContent?.trim().startsWith(label));
    const press = async (label: string, at = 0): Promise<void> => {
        presses(label)[at]!.click();
        await Promise.resolve();
        await nextTick();
    };
    // Each line's parts stand apart by the row's gap, not by spaces in the text.
    const lines = (): string[] =>
        [...element.querySelectorAll(`[role="status"]`)].map((line) => [...line.children].map((part) => part.textContent?.trim() ?? ``).join(` `));
    return { element, resume, reschedule, presses, press, lines };
};

afterEach(() => {
    memoryPolicy.value = undefined;
    setBreakPolicy.mockClear();
    resetSandboxScope();
});

it.each<[string, Partial<ConversationQueue>, ChatMessage[], string | undefined, string, string]>([
    [`low memory`, { paused: `refused` }, [...SENT, MEMORY], undefined, `Not sent · Low memory`, `Send anyway`],
    [`a stop`, { paused: `stopped` }, [...SENT, STOPPED], undefined, `Not sent · The turn was stopped`, `Send now`],
    [`another refusal`, { paused: `refused` }, SENT, undefined, `Not sent · Refused before it ran`, `Send again`],
    // The daemon says a short disk once per conversation, so the press goes past it rather than asking the same again.
    [`a short disk`, { paused: `refused` }, SENT, `sandbox-disk-low`, `Not sent · Refused before it ran`, `Send anyway`],
    [`the ended free trial`, { paused: `refused` }, SENT, `trial-exhausted`, `Not sent · The free trial has ended. Your message is kept`, `Send again`],
])(`keeps the words %s held over why, and lets exactly them go on the press`, async (_why, queue, rows, failureCode, line, label) => {
    const { element, lines, press, resume } = await draw(chatHolding(queue, rows), failureCode === undefined ? {} : { failureCode });
    expect(element.querySelector(`.chat-surface-held`)?.textContent?.trim()).toBe(held().text);
    expect(lines()).toEqual([line]);
    await press(label);
    expect(resume.mock.calls).toEqual([[[`m1`]]]);
    expect(element.querySelector(`[data-held-connect-model]`)?.getAttribute(`href`)).toBe(failureCode === `trial-exhausted` ? modelsHref() : undefined);
});

it(`draws nothing while what waits will go by itself, or nothing waits`, async () => {
    expect((await draw(chatHolding({}))).element.textContent?.trim()).toBe(``);
    expect((await draw(chatHolding({ items: [], paused: `refused` }))).element.textContent?.trim()).toBe(``);
});

it(`offers the memory raise only on a hold that named its ceiling`, async () => {
    // 16 GiB now plus the 4 GiB step, well under the engine's 64.
    expect((await draw(chatHolding({ paused: `refused` }, [...SENT, MEMORY]))).presses(`Raise to 20 GiB`)).toHaveLength(1);
    expect((await draw(chatHolding({ paused: `refused` }, [...SENT, { ...MEMORY, noticeAction: `sendAnyway` }]))).presses(`Raise to`)).toHaveLength(0);
});

// 2026-10-17: a message held on an account spent until 05:00 offered only a send the allowance could only refuse.
it.each([
    [`refused`, MEMORY],
    [`stopped`, STOPPED],
] as const)(`books what a hold (%s) kept for a spent account's reopen, by its ids`, async (paused, row) => {
    const reopensAt = Math.round(Date.now() / 1_000) + 8 * 3_600;
    const { press, reschedule, resume } = await draw(chatHolding({ paused }, [...SENT, row]), { spentReopensAt: reopensAt });
    await press(`Send at`);
    expect(reschedule.mock.calls).toEqual([[{ sendAt: reopensAt * 1_000, sendAtReopen: true }, [`m1`]]]);
    expect(resume).not.toHaveBeenCalled();
});

it(`books a held message for a time of the reader's own from its line`, async () => {
    const { element, reschedule } = await draw(chatHolding({ paused: `refused` }));
    element.querySelector<HTMLButtonElement>(`[data-held-later]`)!.click();
    await nextTick();
    document.querySelector<HTMLButtonElement>(`[aria-pressed="false"]`)!.click();
    await nextTick();
    expect(reschedule.mock.calls).toEqual([[{ sendAt: expect.any(Number) }, [`m1`]]]);
});

it(`takes a person's words back into the composer, and only removes what nobody typed`, async () => {
    const chat = chatHolding({ items: [held(), held({ id: `m2`, voice: `agent` })], paused: `stopped` });
    const unqueue = jest.spyOn(chat.turn.back, `unqueue`).mockResolvedValue(true);
    const { element } = await draw(chat);
    const doors = [...element.querySelectorAll<HTMLButtonElement>(`button[aria-label$="waiting message"]`)];
    expect(doors.map((door) => door.getAttribute(`aria-label`))).toEqual([`Edit waiting message`, `Remove waiting message`]);
    doors[0]!.click();
    expect(unqueue.mock.calls).toEqual([[held()]]);
});

// The sandbox's own answer is no override: writing it clears the chat's, so the chat keeps following the sandbox.
it(`asks what a memory hold does next, writing this chat's own answer and clearing it when it is the sandbox's`, async () => {
    const { element } = await draw(chatHolding({ paused: `refused` }, [...SENT, MEMORY]));
    const armed = (): string | undefined => element.querySelector(`button[role="tab"][aria-selected="true"]`)?.textContent?.trim();
    const answer = async (words: string): Promise<void> => {
        [...element.querySelectorAll<HTMLButtonElement>(`button[role="tab"]`)].find((pill) => pill.textContent?.trim() === words)!.click();
        await Promise.resolve();
        await nextTick();
    };
    expect(armed()).toBe(`Send when memory frees`);
    await answer(`Wait for me`);
    expect(setBreakPolicy).toHaveBeenLastCalledWith(`c1`, `memory`, `wait`);
    memoryPolicy.value = `wait`;
    await nextTick();
    expect(armed()).toBe(`Wait for me`);
    await answer(`Send when memory frees`);
    expect(setBreakPolicy).toHaveBeenLastCalledWith(`c1`, `memory`, null);
});

const MIN = 60_000;
const ABOUT_40 = /^Scheduled · sends in about 4[01] min$/u;

// Each message carries its own booking (2026-10-06): the queue once held one for all, so booking a second re-timed the first.
// A booked line that still waits for something sends nothing ahead of it: the owner never used that press (2026-12-27).
it(`reads each booked message's own time, each with its own Change and no Send now`, async () => {
    const items = [held({ until: Date.now() + 40.5 * MIN }), held({ id: `m2`, until: Date.now() + 24 * 60 * MIN })];
    const { lines, presses } = await draw(chatHolding({ items, paused: `scheduled`, until: items[0]!.until }));
    const [first, second] = lines();
    expect(first).toMatch(ABOUT_40);
    expect(second).not.toBe(first);
    expect([presses(`Change`).length, presses(`Send now`).length]).toEqual([2, 0]);
});

it(`lets only the stopped message go, a booked one beside it keeping its time`, async () => {
    const items = [held(), held({ id: `m2`, until: Date.now() + 40.5 * MIN })];
    const { lines, press, resume } = await draw(chatHolding({ items, paused: `stopped` }));
    expect(lines()).toEqual([`Not sent · The turn was stopped`, expect.stringMatching(ABOUT_40)]);
    await press(`Send now`);
    expect(resume.mock.calls).toEqual([[[`m1`]]]);
});

// A sandbox older than per-message bookings keeps one for its whole queue: the queue's `until` or `after`, none on a message.
it(`draws a queue an older sandbox booked as a whole under one line`, async () => {
    const { lines } = await draw(chatHolding({ items: [held(), held({ id: `m2` })], paused: `scheduled`, until: Date.now() + 40.5 * MIN }));
    expect(lines()).toEqual([expect.stringMatching(ABOUT_40)]);
    expect((await draw(chatHolding({ paused: `scheduled`, until: Date.now() - 1 }))).lines()).toEqual([`Scheduled · sends in a moment`]);
    expect((await draw(chatHolding({ paused: `scheduled`, after: `gone-fox` }))).lines()).toEqual([`Scheduled · waits for an agent that is gone`]);
});

// Booked for a spent account's reopen, then the chat moved to an account with room: the message sat out a day for an
// allowance nobody needed. The reason is the sandbox's record (`reopenOf`), never guessed from the instant (2026-10-20).
// Said without a press that sends it, the reader was left with a message and no way to start it (2026-12-28).
describe(`a booking for an allowance the chat may no longer wait on`, () => {
    const reopens = Math.round(Date.now() / 1_000) + 26 * 3_600;
    const kept = providerAccounts.value;
    afterEach(() => {
        providerAccounts.value = kept;
    });
    const account = (id: string, label: string, percent: number) => ({
        id,
        label,
        connectedAt: 0,
        usage: {
            measuredAt: Date.now(),
            groups: [{ id: `plan`, gates: `all` as const, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: percent, resetsAt: reopens, gates: `all` as const }] }],
        },
    });
    const PRO = { agent: `claude`, account: `pro` } as const;
    it.each([
        [`names both accounts once the chat runs on one with room`, `max`, { reopenOf: PRO }, 100, `Booked for when Claude Pro reopens, but Claude Max, which this chat runs on now, has room.`],
        [`says it on a key with no allowance to read`, undefined, { reopenOf: PRO }, 100, `Booked for when Claude Pro reopens, but the account this chat runs on now has room.`],
        [`says the account it waited for reopened early`, `pro`, { reopenOf: PRO }, 20, `Booked for when Claude Pro reopens, and it has room again.`],
        [`says nothing while the chat still runs on the spent account`, `pro`, { reopenOf: PRO }, 100, undefined],
        [`says nothing for a time somebody chose, however close to a reopen`, `max`, {}, 100, undefined],
    ] as const)(`%s`, async (_name, on, chosen, proPercent, said) => {
        providerAccounts.value = { ...kept, claude: [account(`pro`, `Claude Pro`, proPercent), account(`max`, `Claude Max`, 50)] };
        const until = reopens * 1_000;
        const chat = chatHolding({ items: [held({ until, ...chosen })], paused: `scheduled`, until });
        chat.selection.apply({ kind: `set`, picks: { provider: on === undefined ? `endpoint/anthropic` : `claude`, model: `claude-sonnet-5`, ...(on === undefined ? {} : { account: on }) } });
        const { element, presses, press, resume } = await draw(chat);
        const note = element.querySelector(`[role="note"]`)?.textContent?.trim();
        expect(note).toBe(said);
        expect(presses(`Send now`)).toHaveLength(said === undefined ? 0 : 1);
        if (said !== undefined) {
            await press(`Send now`);
            expect(resume.mock.calls).toEqual([[[`m1`]]]);
        }
    });

    it(`continues now what was a Continue booked for the reopen`, async () => {
        providerAccounts.value = { ...kept, claude: [account(`pro`, `Claude Pro`, 20)] };
        const until = reopens * 1_000;
        const chat = chatHolding({ items: [held({ text: ``, continues: true, until, reopenOf: PRO })], paused: `scheduled`, until });
        chat.selection.apply({ kind: `set`, picks: { provider: `claude`, model: `claude-sonnet-5`, account: `pro` } });
        const { press, resume } = await draw(chat);
        await press(`Continue now`);
        expect(resume.mock.calls).toEqual([[[`m1`]]]);
    });
});

// Words booked on one model went out on it under a composer naming another, and nothing on screen said so (2026-10-20).
it.each<[string, QueuedMessage[`serves`], ChatMessage[], RegExp | undefined]>([
    [`names both where the composer points elsewhere`, { agent: `claude`, harness: `native`, model: `claude-opus-5` }, SENT, /Waiting to go on Claude Code · .+\. The composer is on Codex · .+\..*Move it there/su],
    [`says nothing where they agree`, { agent: `codex`, harness: `native`, model: `gpt-6` }, SENT, undefined],
    [`says nothing where the sandbox does not say`, undefined, SENT, undefined],
    // A booked first message has nothing above it to say which model answers it.
    [`says where they go on a chat with nothing in it yet`, { agent: `codex`, harness: `native`, model: `gpt-6` }, [], /Goes on Codex · .+\./u],
])(`says where waiting words go: %s`, async (_name, serves, rows, said) => {
    const until = Date.now() + 60 * MIN;
    const chat = chatHolding({ items: [held({ until, serves })], paused: `scheduled`, until }, rows);
    chat.selection.apply({ kind: `set`, picks: { provider: `codex`, harness: `native`, model: `gpt-6` } });
    const note = (await draw(chat)).element.querySelector(`[role="note"]`)?.textContent;
    if (said === undefined) {
        expect(note).toBeUndefined();
    } else {
        expect(note).toMatch(said);
    }
});

// The subscription's own reading feeds the press, rather than a reset stubbed on the view.
it(`books for the reopen a spent subscription's own reading names`, async () => {
    const at = Math.floor(Date.now() / 1000) + 3600;
    const windows = [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 100, gates: `all` as const, resetsAt: at }];
    translatorAccounts.value = { ...translatorAccounts.value, codex: [{ name: `sub`, label: `ChatGPT`, usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows }] } }] };
    const chat = chatHolding({ paused: `refused` });
    chat.selection.apply({ kind: `set`, picks: { provider: `codex`, harness: `native` } });
    const { press, reschedule } = await draw(chat);
    await press(`Send in `);
    expect(reschedule.mock.calls).toEqual([[{ sendAt: at * 1000, sendAtReopen: true }, [`m1`]]]);
});

// A reading with no reopen is said, never obeyed, since the reading lags the provider (2026-12-07: the press was greyed).
it.each([
    [`reset time is unknown`, { usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all` as const, windows: [{ id: `plan:1d`, utilization: 100, gates: `all` as const }] }] } }],
    [`Verify this account`, { cooling: { verify: `https://example.com/verify`, reason: `Confirm your account` } }],
])(`explains a wall with no reopen (%s) and still sends on the press`, async (said, reading) => {
    translatorAccounts.value = { ...translatorAccounts.value, gemini: [{ name: `google`, label: `Google`, ...reading }] };
    const chat = chatHolding({ paused: `refused` });
    chat.selection.apply({ kind: `set`, picks: { provider: `gemini`, harness: `native` } });
    const { element, press, resume } = await draw(chat);
    expect(element.textContent).toContain(said);
    await press(`Send again`);
    expect(resume.mock.calls).toEqual([[[`m1`]]]);
});
