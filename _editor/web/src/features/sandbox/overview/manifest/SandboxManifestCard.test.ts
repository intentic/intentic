// Pins that a collapsed row shows only a file name and a status tag, no preamble or complaint count.
// jsdom: mounts the component tree and reads rendered text.
import "@intentic/testing/dom";
import { STATE_DIR } from "@intentic/constants";
import type { ManifestProblemReport, ManifestRepair } from "@intentic/sandbox-contract/schemas/system";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";

const reports = ref<ManifestProblemReport[]>([]);
const repair = jest.fn<(request: ManifestRepair) => Promise<void>>(async () => undefined);
jest.doMock(`../../extensions/useManifestProblems`, () => ({
    useManifestProblems: () => ({ reports, hasProblems: computed(() => reports.value.length > 0), repair }),
}));

const opened = jest.fn();
jest.doMock(`../../../../models/workspace/files/openFileRef`, () => ({ openWorkspaceRef: (path: string) => opened(path) }));
jest.doMock(`../../../../parts/fleet/FixWithAgent.vue`, () => ({
    default: { props: [`fix`], render: () => h(`button`, { type: `button`, "data-fix-with-agent": true }, `Fix with agent`) },
}));

const { default: SandboxManifestCard } = await import("./SandboxManifestCard.vue");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

const SETTINGS = `${STATE_DIR}/config/settings.json`;

let app: App | undefined;

const mount = (problems: ManifestProblemReport[`problems`]): HTMLElement => {
    reports.value = problems.length === 0 ? [] : [{ path: SETTINGS, problems }];
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxManifestCard) });
    app.component(`Icon`, IconStub);
    // Records what each hover would say, so a test can read the tooltip a name carries.
    app.directive(`tooltip`, { mounted: (node: HTMLElement, binding: { value?: unknown }) => (node.dataset[`tooltip`] = String(binding.value)) });
    app.mount(el);
    return el;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    opened.mockReset();
    repair.mockClear();
    reports.value = [];
    document.body.replaceChildren();
    forgetOperations();
});

// Opens the row via its chevron; the diagnosis and buttons only exist once it's open.
// Vue skips a bubbling event's handler attached in the millisecond of the press (runtime-dom's `_vts`), so a press in the
// one the body was drawn in passes the body's `@click.stop` and closes the row: the clock has to move on first.
const open = async (el: HTMLElement): Promise<void> => {
    el.querySelector<HTMLElement>(`[aria-expanded="false"]`)?.click();
    await nextTick();
    const drawn = Date.now();
    await waitFor(() => expect(Date.now()).toBeGreaterThan(drawn), { interval: 1 });
};

const pressable = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim() === label);

it(`takes the stray key out from the row itself`, async () => {
    const el = mount([{ kind: `unknownKey`, detail: `contextShelf` }]);
    await open(el);

    pressable(el, `Remove it`)?.click();
    expect(repair).toHaveBeenCalledWith({ path: SETTINGS, key: `contextShelf` });
});

it(`sends the guess as a rename, carrying the value across`, async () => {
    const el = mount([{ kind: `unknownKey`, detail: `skils`, suggestion: `skills` }]);
    await open(el);

    pressable(el, `Rename it`)?.click();
    expect(repair).toHaveBeenCalledWith({ path: SETTINGS, key: `skils`, to: `skills` });
});

it(`offers an agent beside an invalid entry`, async () => {
    const el = mount([{ kind: `invalidEntry`, detail: `Shorts, brief: Too big: expected string to have <=200 characters.` }]);
    await open(el);

    expect(pressable(el, `Fix with agent`)).toBeInstanceOf(HTMLButtonElement);
});

it(`says why a repair did not happen, where it was asked for`, async () => {
    repair.mockRejectedValueOnce(new Error(`"contextShelf" is not in .intentic/config/settings.json any more`));
    const el = mount([{ kind: `unknownKey`, detail: `contextShelf` }]);
    await open(el);

    pressable(el, `Remove it`)?.click();
    await nextTick();
    await nextTick();
    expect(el.textContent).toContain(`Couldn't remove "contextShelf".`);
});
