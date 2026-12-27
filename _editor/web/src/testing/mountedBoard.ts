import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import AgentsView from "../features/agents/board/AgentsView.vue";
import { BOARD_COVER } from "../features/agents/board/view/boardOpening";
import { closeSubagent } from "../models/conversations/panel/subagentView";
import { useAgents } from "../models/fleet/useAgents";
import { queryClient } from "../lib/queryPersistence";
import { router } from "../router";

/** Cards the board scrolled to, by title. The DOM stand-in has no scrollIntoView of its own. */
export const scrolledTo: string[] = [];
globalThis.Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolledTo.push(this.getAttribute(`aria-label`) ?? ``);
};

/** Cards the board drew again, by title. A card drawn for nothing changes nothing on the page, so only this tells. */
export const redrawn: string[] = [];

let app: App | undefined;

export const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};

/** The real board on the page, whole and with its cover off (boardOpening.ts). One at a time: it claims global commands that refuse a second claim. */
export const mountBoard = async (props: { withCorner?: boolean } = {}): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.appendChild(el);
    app = createApp({ render: () => h(AgentsView, props) });
    const covered = ref(true);
    app.provide(BOARD_COVER, covered);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mixin({
        updated() {
            const { agent } = this.$props as { agent?: { title?: string } };
            if (this.$options.__name === `AgentCard`) {
                redrawn.push(agent?.title ?? ``);
            }
        },
    });
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.use(PrimeVue);
    app.mount(el);
    await waitFor(() => expect(cardsIn(el).length > 0).toBe(useAgents().fleet.value.length > 0));
    await waitFor(() => expect(covered.value).toBe(false));
    // The frame after, from which a card that arrives is news.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await dealt(el);
    return el;
};

/** A long lane is drawn over a few frames (laneFill.ts): waits until none is left to draw. */
export const dealt = async (board: HTMLElement): Promise<void> => {
    await settle();
    await waitFor(() => expect(board.querySelector(`[data-lane-rest]`)).toBeNull());
    await settle();
};

const title = (press: Element): string => press.getAttribute(`aria-label`)!.replace(`Focus agent: `, ``);

/** The cards drawn in a lane, or on the whole board, by title; one on its way out is gone. */
export const cardsIn = (board: HTMLElement, lane?: string): string[] =>
    [...board.querySelectorAll(`${lane === undefined ? `` : `[data-lane="${lane}"] `}button[aria-label^="Focus agent: "]:not(.lane-leave-active)`)]
        .filter((press) => press.closest(`.lane-leave-active`) === null)
        .map(title);

export const cardPress = (board: HTMLElement, name: string): HTMLElement => board.querySelector<HTMLElement>(`button[aria-label="Focus agent: ${name}"]`)!;

/** Every test starts from one fresh chat and an empty board, and leaves nothing mounted. The suite clears the browser storage first. */
export const freshBoards = (): void => {
    beforeEach(async () => {
        resetSandboxScope();
        scrolledTo.length = 0;
        redrawn.length = 0;
        await nextTick();
    });
    afterEach(() => {
        app?.unmount();
        app = undefined;
        document.body.replaceChildren();
        queryClient.clear();
        closeSubagent();
        jest.restoreAllMocks();
    });
};
