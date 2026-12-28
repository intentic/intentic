import { mounting } from "../../testing/mounting";
import type { ComputerEntry, FolderListing } from "@intentic/sandbox-contract/schemas/computer-files";
import { type Component, computed, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import * as actualComputerFiles from "../../models/computer-files/computerFiles";
import type { FileComputer } from "../../models/computer-files/fileComputers";
import { closeSendTo, sendToAsk } from "../../models/send-to/sendToAsk";

// One computer's files as a person works through them. The computer itself is the seam: what it lists and what it finds
// are answered here, everything from there to the screen is the real thing.

const HOME: FolderListing = {
    places: [
        { kind: `home`, name: `ada`, path: `/home/ada` },
        { kind: `documents`, name: `Documents`, path: `/home/ada/Documents` },
    ],
    path: `/home/ada`,
    trail: [{ name: `ada`, path: `/home/ada` }],
    entries: [
        { name: `.ssh`, path: `/home/ada/.ssh`, kind: `folder`, hidden: true, closed: true },
        { name: `Documents`, path: `/home/ada/Documents`, kind: `folder` },
        { name: `plan.msi`, path: `/home/ada/plan.msi`, kind: `file`, size: 2048 },
        { name: `rates.msi`, path: `/home/ada/rates.msi`, kind: `file`, size: 512 },
    ],
    total: 4,
};
const FOUND: ComputerEntry = { name: `Invoice 1042.msi`, path: `/home/ada/Documents/Invoice 1042.msi`, kind: `file`, size: 900 };

const real = { ...actualComputerFiles };
jest.doMock("../../models/computer-files/computerFiles", () => ({
    ...real,
    // no waiting out a pause in the typing
    FIND_PAUSE_MS: 0,
    useComputerFolder: () => ({
        query: { data: ref(HOME), isPlaceholderData: ref(false) },
        loaded: ref({ state: `ready`, data: HOME, refreshing: false, refreshError: undefined }),
    }),
    useComputerFind: (computers: () => readonly string[]) => ({
        hits: computed(() =>
            computers().map((connection) => ({
                computer: connection,
                hit: { ...FOUND, folder: `ada/Documents`, folderPath: `/home/ada/Documents` },
            })),
        ),
        stopped: ref(`time`),
        searching: ref(false),
        error: ref(undefined),
        retry: () => {},
    }),
}));
const { default: ComputerFiles } = await import("./ComputerFiles.vue");

const computer: FileComputer = { key: `rig`, label: `rig`, sides: [{ key: `rig`, connection: `rig`, title: `Ubuntu`, state: `ready` }] };
const mountPlain = mounting();
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
const mount = (component: Component, props: Record<string, unknown> = {}): HTMLElement =>
    mountPlain(component, props, { plugins: [(app) => app.use(router)] });
const rowsOf = (page: HTMLElement): (string | undefined)[] =>
    [...page.querySelectorAll<HTMLElement>(`[data-computer-entry]`)].map((row) => row.dataset[`computerEntry`]);
const button = (page: HTMLElement, name: string): HTMLButtonElement | undefined =>
    [...page.querySelectorAll<HTMLButtonElement>(`button`)].find(
        (each) => each.textContent?.trim() === name || each.getAttribute(`aria-label`) === name,
    );
const press = async (page: HTMLElement, name: string): Promise<void> => {
    button(page, name)?.click();
    await nextTick();
};
// The place and the ticks held as the page that draws it holds them.
const holding = (): HTMLElement => {
    const at = ref({});
    const picked = ref<readonly unknown[]>([]);
    return mount(() =>
        h(ComputerFiles, {
            computer,
            at: at.value,
            "onUpdate:at": (next: object) => (at.value = next),
            picked: picked.value as never,
            "onUpdate:picked": (next: readonly unknown[]) => (picked.value = next),
        }),
    );
};

afterEach(() => closeSendTo());

it(`lists the folder without what the computer's own file manager hides, until it is asked for`, async () => {
    const page = mount(ComputerFiles, { computer, at: {} });
    expect(rowsOf(page)).toEqual([`Documents`, `plan.msi`, `rates.msi`]);
    await press(page, `Show 1 hidden`);
    expect(rowsOf(page)).toEqual([`.ssh`, `Documents`, `plan.msi`, `rates.msi`]);
});

it(`goes into a folder and opens a file by saying where it now stands`, async () => {
    const places: unknown[] = [];
    const page = mount(ComputerFiles, { computer, at: {}, "onUpdate:at": (place: unknown) => places.push(place) });
    page.querySelector<HTMLElement>(`[data-computer-entry="Documents"] button`)?.click();
    page.querySelector<HTMLElement>(`[data-computer-entry="plan.msi"] button`)?.click();
    await nextTick();
    expect(places).toEqual([
        { connection: `rig`, folder: `/home/ada/Documents` },
        { connection: `rig`, folder: undefined, file: `/home/ada/plan.msi` },
    ]);
});

it(`sends every file ticked, each named with the computer it is on`, async () => {
    const page = holding();
    await press(page, `Select`);
    expect(button(page, `Send to…`)?.disabled).toBe(true);
    for (const name of [`plan.msi`, `rates.msi`]) {
        page.querySelector<HTMLElement>(`[data-computer-entry="${name}"] button`)?.click();
        await nextTick();
    }
    await press(page, `Send to…`);
    expect(sendToAsk.value?.items).toEqual([
        { source: { kind: `computer`, computer: `rig`, path: `/home/ada/plan.msi` }, name: `plan.msi`, size: 2048 },
        { source: { kind: `computer`, computer: `rig`, path: `/home/ada/rates.msi` }, name: `rates.msi`, size: 512 },
    ]);
    expect(sendToAsk.value?.here).toBe(true);
});

it(`looks for a name over the whole computer, says where each was found and that it stopped early`, async () => {
    const page = holding();
    const field = page.querySelector<HTMLInputElement>(`input`);
    if (field === null) {
        throw new Error(`no search field`);
    }
    field.value = `invoice`;
    field.dispatchEvent(new Event(`input`, { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rowsOf(page)).toEqual([`Invoice 1042.msi`]);
    const found = page.querySelector(`[data-found]`)?.textContent ?? ``;
    expect([found.includes(`ada/Documents`), found.includes(`Stopped after 10 seconds`)]).toEqual([true, true]);
});

it(`says a computer is away, or runs an agent too old for this, instead of asking it`, () => {
    const [side] = computer.sides;
    const said = ([`away`, `old`] as const).map((state) =>
        mount(ComputerFiles, { computer: { ...computer, sides: [{ ...side, state }] }, at: {} }).textContent?.trim(),
    );
    expect(said).toEqual([`rig is not connected`, `rig runs an agent too old to show its filesUpdate the agent`]);
});
