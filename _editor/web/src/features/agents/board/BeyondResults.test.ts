import "@intentic/testing/dom";
import { fleetAgent } from "../../../testing/fleetAgent";
import { mounting } from "../../../testing/mounting";

jest.doMock("../../../client/auth/useAuth", () => ({ useAuth: () => ({ user: ref(undefined) }) }));
jest.doMock("../../../workbench/presence/usePresence", () => ({ presenceOthers: ref([]) }));

import { nextTick, ref } from "vue";

const { default: BeyondResults } = await import("./BeyondResults.vue");
const mount = mounting();

const parent = fleetAgent(`parent`, { title: `Plan the release` });
const child = fleetAgent(`child`, { title: `Write the notes` });

const results = (openSession = jest.fn()): HTMLElement =>
    mount(BeyondResults, {
        agents: [parent],
        sessions: [{ id: `old`, title: `An earlier talk`, updatedAt: 1 }],
        label: `2 more`,
        open: true,
        fill: true,
        flow: false,
        narrow: false,
        needle: ``,
        matchCase: false,
        snippetOf: () => undefined,
        idMatchOf: () => undefined,
        matchingChildren: (agent: { id: string }) => (agent.id === `parent` ? [child] : []),
        ringed: () => false,
        busy: () => false,
        onOpenSession: openSession,
    });
const rowsOf = (host: HTMLElement): (string | undefined)[] => [...host.querySelectorAll(`[data-day] > ul > li`)].map((row) => row.textContent?.trim());

// A row for each thing found: an agent whose children are folded was drawn a second time, as an earlier chat.
it(`draws an agent once, folded, and an earlier chat as the one that opens as a tab`, async () => {
    const openSession = jest.fn();
    const host = results(openSession);
    const rows = rowsOf(host);
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row?.includes(`Plan the release`))).toHaveLength(1);

    const earlier = [...host.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `An earlier talk`);
    earlier?.click();
    expect(openSession).toHaveBeenCalledWith(`old`);

    host.querySelector<HTMLElement>(`[data-beyond-children]`)?.click();
    await nextTick();
    expect(rowsOf(host)).toHaveLength(2);
    expect(host.querySelector(`[data-beyond-child-list]`)?.textContent).toContain(`Write the notes`);
});
