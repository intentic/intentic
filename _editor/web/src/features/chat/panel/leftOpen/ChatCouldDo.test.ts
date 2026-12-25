import "@intentic/testing/dom";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { LeftOpen, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { computed, nextTick, ref } from "vue";
import * as useSandboxOriginal from "../../../../client/sandbox/useSandbox";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";

// A press on what the last turn left goes by the account it would run on: sent, booked for that account's reopen, or
// written into the message box, and never a message the provider can only refuse.

const EXCEL: LeftOpenItem = { id: `w1`, kind: `work`, text: `Stream the Excel export` };
const PROGRESS: LeftOpenItem = { id: `w2`, kind: `work`, text: `Show progress` };
const leftOpen: LeftOpen = { at: 0, run: `r1`, items: [EXCEL, PROGRESS] };

const setBreakPolicy = jest.fn(async () => undefined);
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ agentById: () => ({ leftOpen, attention: {} }), setBreakPolicy, setAsideLeftOpen: async () => undefined }),
}));
jest.doMock("../../../../models/sandbox/useSandboxSettings", () => ({ useSandboxSettings: () => ({ settings: computed(() => undefined) }) }));
const realUseSandbox = useSandboxOriginal.useSandbox;
jest.doMock("../../../../client/sandbox/useSandbox", () => ({ ...useSandboxOriginal, useSandbox: () => ({ ...realUseSandbox(), reachable: computed(() => true) }) }));

const { default: ChatCouldDo } = await import("./ChatCouldDo.vue");

const mount = mounting();
const BOTH = `Do this too:\n- ${EXCEL.text}\n- ${PROGRESS.text}`;

// The line over a chat whose next turn would run on an account reading as given.
const draw = ({ spentReopensAt, servingState, connected = true }: { spentReopensAt?: number; servingState?: AccountState; connected?: boolean } = {}) => {
    const chat = new Conversation(`c1`);
    const say = jest.spyOn(chat.turn, `say`).mockResolvedValue(undefined);
    const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
    const view = {
        ...conversationView(computed(() => chat)),
        connected: computed(() => connected),
        servingState: computed(() => servingState),
        spentReopensAt: ref(spentReopensAt),
    };
    const draftMessage = (words: string): void => void (chat.draft.value = words);
    const element = mount(ChatCouldDo, {}, { provides: [provided(PANE_VIEW, view), provided(CHAT_SURFACE, { imageUrl: () => undefined, draftMessage })] });
    const words = (): string => element.textContent?.replaceAll(/\s+/gu, ` `).trim() ?? ``;
    const press = async (label: RegExp): Promise<void> => {
        [...element.querySelectorAll(`button`)].find((button) => label.test(button.textContent?.trim() ?? ``))!.click();
        await nextTick();
    };
    return { chat, say, schedule, words, press };
};

it(`sends at once on an account with room`, async () => {
    const { chat, say, schedule, press } = draw();
    await press(/^Do these$/u);
    expect(say.mock.calls.map(([sent]) => sent)).toEqual([BOTH]);
    expect([schedule.mock.calls.length, chat.draft.value]).toEqual([0, ``]);
});

it(`books for a spent account's reopen, says when on the press, and offers nothing twice while that waits`, async () => {
    const spentReopensAt = Math.round(Date.now() / 1_000) + 74 * 60;
    const { chat, say, schedule, words, press } = draw({ spentReopensAt });
    await press(/Do in 7\dm$/u);
    expect(schedule.mock.calls).toEqual([[BOTH, { sendAt: spentReopensAt * 1_000, sendAtReopen: true }]]);
    expect(say).not.toHaveBeenCalled();
    chat.queue.value = { revision: 1, items: [{ id: `m1`, text: `Do this too:\n- ${EXCEL.text}`, voice: `person`, queuedAt: 0, revision: 1 }] };
    await nextTick();
    expect(words()).toContain(PROGRESS.text);
    expect(words()).not.toContain(EXCEL.text);
    chat.queue.value = { revision: 2, items: [{ id: `m1`, text: BOTH, voice: `person`, queuedAt: 0, revision: 2 }] };
    await nextTick();
    expect(words()).toBe(``);
});

it.each<[string, Parameters<typeof draw>[0]]>([
    [`an account that reads spent with no reset named`, { servingState: { kind: `spent` } as AccountState }],
    [`a chat with nothing connected to send with`, { connected: false }],
])(`writes the words into the message box for %s`, async (_why, on) => {
    const { chat, say, schedule, words, press } = draw(on);
    await press(/^Add to message$/u);
    expect(chat.draft.value).toBe(BOTH);
    expect([say.mock.calls.length, schedule.mock.calls.length, words()]).toEqual([0, 0, ``]);
});
