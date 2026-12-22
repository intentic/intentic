// How much of the archive the board draws when the door opens: drawn whole, a thousand-session archive built a thousand
// cards in one frame. Asserted through the real board, since what matters is DOM card count, the tail row, and the
// header count reporting the pile rather than the page.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, createApp, h, nextTick } from "vue";
import { queryClient } from "../../../lib/queryPersistence";
import { useAgents } from "../../../models/fleet/useAgents";
import { setAgents } from "../../../models/fleet/useAgents-registry";
import { router } from "../../../router";
import AgentsView from "./AgentsView.vue";
import { IconStub } from "@intentic/ui/testing";

// Same import-time globals boardSelection.test.ts installs: matchMedia keeps desktop, the unreported ResizeObserver
// keeps three columns, and jsdom has no scrollIntoView.
(() => {
    globalThis.Element.prototype.scrollIntoView = function scrollIntoView(): void {};
})();

let app: App | undefined;
const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
};

const mountBoard = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.appendChild(el);
    app = createApp({ render: () => h(AgentsView) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await settle();
    return el;
};

beforeEach(async () => {
    localStorage.clear();
    resetSandboxScope();
    await nextTick();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
});

// A pile of filed-away sessions, newest first, written straight onto the store's archive half, like the daemon's own
// answer (loadArchived); the board's own request for it reaches no daemon here.
const fileAway = (count: number): void => {
    useAgents().archived.value = Array.from({ length: count }, (_unused, at) => ({
        id: `old${at}`,
        title: `old ${at}`,
        status: `landed` as const,
        provider: `claude` as const,
        harness: `native` as const,
        updatedAt: 10_000 - at,
        archivedAt: 20_000 - at,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        open: false,
        unread: false,
        unsent: false,
    }));
};

// One live agent, so the Finished lane has a door to open and the board isn't on its first-run screen.
const live = (): void =>
    setAgents(
        [
            {
                id: `live`,
                title: `on the board`,
                status: `landed`,
                provider: `claude`,
                harness: `native`,
                updatedAt: 9_000,
                attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
            } satisfies AgentSummary,
        ],
        100,
    );

// The Finished lane is the board's third section; cards mid-leave-transition are excluded, since jsdom never fires
// transitionend.
const archiveCards = (el: HTMLElement): string[] =>
    [...el.querySelectorAll(`section`)[2]!.querySelectorAll(`[aria-label^="Focus agent:"]:not(.lane-leave-active)`)].map((card) =>
        card.getAttribute(`aria-label`)!.replace(`Focus agent: `, ``),
    );
// The lane's tail: a direct child of its card box (cornerFit.ts), unlike the header's own buttons. Absent once the whole pile is drawn.
const tailRow = (el: HTMLElement): HTMLElement | null => el.querySelectorAll(`section`)[2]!.querySelector(`:scope > div > button`);
// A page is drawn from what is in sight down (laneFill.ts): wait until none of it is left to draw.
const filled = async (el: HTMLElement): Promise<void> => {
    await settle();
    await waitFor(() => expect(el.querySelector(`[data-lane-rest]`)).toBeNull(), SETTLES);
    await settle();
};
const openArchive = async (el: HTMLElement): Promise<void> => {
    el.querySelector<HTMLElement>(`[aria-label^="Open the archive"]`)!.click();
    await filled(el);
};

// Rendering 70 real cards in jsdom can exceed the default hang bound on a busy CI runner.
it(`adds a page at a time, and stops offering when there is nothing left behind the row`, async () => {
    live();
    fileAway(70);
    const board = await mountBoard();
    await openArchive(board);
    // Newest-archived first, from the top: the page is the head of the list, not a sample of it.
    expect(archiveCards(board).slice(0, 3)).toEqual([`old 0`, `old 1`, `old 2`]);
    expect([archiveCards(board).length, tailRow(board)?.textContent?.trim()]).toEqual([30, `40 more`]);

    tailRow(board)!.click();
    await filled(board);
    expect(archiveCards(board)).toHaveLength(60);
    expect(tailRow(board)?.textContent?.trim()).toBe(`10 more`);

    tailRow(board)!.click();
    await filled(board);
    expect(archiveCards(board)).toHaveLength(70);
    expect(tailRow(board)).toBeNull();
    // 70 real cards rendered in jsdom can pass the default bound on a busy CI runner.
}, 60_000);

// The board's motion hides a card's old element while it changes lanes, so a copy left in the archive stood as a blank row.
it(`drops a card a message brought back from the open archive, leaving no blank row`, async () => {
    live();
    fileAway(3);
    const board = await mountBoard();
    await openArchive(board);
    expect(archiveCards(board)).toEqual([`old 0`, `old 1`, `old 2`]);

    const { archivedAt: _filed, open: _open, unread: _unread, unsent: _unsent, ...back } = useAgents().archived.value[0]!;
    const standing = useAgents().fleet.value.filter((agent) => agent.id === `live`);
    setAgents([...standing, { ...back, status: `running` }] as AgentSummary[], 101);
    await filled(board);

    expect(archiveCards(board)).toEqual([`old 1`, `old 2`]);
    expect(board.querySelectorAll(`section`)[1]!.querySelector(`[aria-label="Focus agent: old 0"]`)).not.toBeNull();
});
