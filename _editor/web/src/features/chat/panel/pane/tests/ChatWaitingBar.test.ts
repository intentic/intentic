import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../../../../models/agent-status/agentStatus-standing";
import { conversationView, PANE_VIEW } from "../../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import ChatWaitingBar from "../ChatWaitingBar.vue";

// A message held for low memory sat at the transcript's foot, out of view, and the board called it an error: the bar over
// the composer says it is held, with the two ways on, and stands in only while the held line itself is out of view.

let unmount: () => void = () => {};
afterEach(() => {
    unmount();
    document.body.replaceChildren();
    unstubAllGlobals();
    resetSandboxScope();
});

const CARD: AgentStanding = {
    status: `error`,
    attention: NO_ATTENTION,
    failureCode: `sandbox-memory-low`,
    failure: `Sandbox memory is low: 4.9 GiB resident + 2.4 GiB swapped, against 8.0 GiB. Starting another agent now can slow the running ones down.`,
};
const barOver = async (card: AgentStanding, inside: HTMLElement = document.body) => {
    const chat = new Conversation(`c1`);
    chat.queue.value = {
        items: [{ id: `m-1`, text: `make it pass antivirus`, voice: `person`, queuedAt: 1_000, revision: 1 }],
        revision: 1,
        paused: `refused`,
    };
    const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
    const element = document.createElement(`div`);
    inside.append(element);
    const app = createApp({ render: () => h(ChatWaitingBar, { canDrive: true }) });
    app.provide(
        PANE_VIEW,
        conversationView(
            computed(() => chat),
            () => card,
        ),
    );
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    unmount = () => app.unmount();
    // The held line is looked for on the tick after the bar mounts.
    await nextTick();
    await nextTick();
    return {
        resume,
        said: (): string => element.querySelector(`[role="status"]`)?.textContent ?? ``,
        press: async (label: string): Promise<void> => {
            [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)!.click();
            await nextTick();
        },
    };
};

it(`says held with the figures, sends the held message alone on Send anyway, and folds away on Wait`, async () => {
    const { resume, said, press } = await barOver({ ...CARD, next: { kind: `room` } });
    expect(said()).toContain(`sandbox memory is low (4.9/8.0 GiB) · sends once memory frees up`);
    await press(`Send anyway`);
    expect(resume.mock.calls).toEqual([[[`m-1`]]]);
    await press(`Wait`);
    expect(said()).toBe(``);
});

it(`promises nothing goes by itself where the chat waits for a press`, async () => {
    const { said } = await barOver(CARD);
    expect(said()).toContain(`Held`);
    expect(said()).not.toContain(`sends once memory frees up`);
});

it(`stays away while the held line is on screen, and stands in for it once it is scrolled out of view`, async () => {
    let tell: (ratio: number) => void = () => {};
    stubGlobal(
        `IntersectionObserver`,
        class {
            constructor(callback: (entries: unknown[]) => void) {
                tell = (intersectionRatio) => callback([{ boundingClientRect: { height: 20 }, intersectionRatio }]);
            }
            observe(): void {}
            disconnect(): void {}
        },
    );
    document.body.innerHTML = `<div class="chat-scroller"><div data-held-press></div><div class="chat-footer"></div></div>`;
    const { said } = await barOver(CARD, document.querySelector<HTMLElement>(`.chat-footer`)!);
    tell(1);
    await nextTick();
    expect(said()).toBe(``);
    tell(0);
    await nextTick();
    expect(said()).toContain(`Held`);
});
