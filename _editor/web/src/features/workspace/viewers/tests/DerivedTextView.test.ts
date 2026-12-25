// A file's rendered text as a reader sees it, and when the pane asks for it to be made.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import PrimeVue from "primevue/config";
import { h, nextTick, type Ref, ref, unref } from "vue";
import { mounting } from "../../../../testing/mounting";
import type { WorkspaceDerived } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";

// The daemon seam, stubbed: `read` is what opening the file answers, `derive` what asking for it now answers. `hold`
// keeps a call unanswered, which is the only way to assert what the pane shows while it waits.
// The cache module next door is NOT stubbed: what this tab already read, and whether a file version has had a
// derivation asked for it, are two of the things under test here.
const answers: { read: WorkspaceDerived; derive?: WorkspaceDerived; hold?: boolean } = {
    read: { present: false, path: `bundle.zip`, derivable: true, state: `idle` },
};
const derived = jest.fn();
let release: ((value: WorkspaceDerived) => void) | undefined;
let refuse: ((error: Error) => void) | undefined;
const answer = (value: WorkspaceDerived): Promise<WorkspaceDerived> =>
    answers.hold === true
        ? new Promise<WorkspaceDerived>((resolve, reject) => {
              release = resolve;
              refuse = reject;
          })
        : Promise.resolve(value);
jest.doMock("../../files/derivedText", () => ({
    readDerivedText: () => answer(answers.read),
    deriveText: (path: string) => {
        derived(path);
        return answer(answers.derive ?? answers.read);
    },
}));
// Live epochs: stores in the app, locals here. `changeEpochOf` is constant, so that watch fires once per mount;
// `derivedEpoch` is a real ref, since a plain field would not re-trigger the watch and the test would pass on a
// component that never re-reads — which is the bug being covered.
const derivedEpoch = ref(0);
jest.doMock("../../../../models/workspace/changes/useWorkspaceLive", () => ({
    changeEpochOf: () => 0,
    derivedEpochOf: () => derivedEpoch.value,
}));

const { default: DerivedTextView } = await import("../DerivedTextView.vue");
// The real cache, not a stand-in: seeding it is how a test says "this tab has read that file before", and its
// once-per-version rule is what stops a pane that re-reads from deriving the same file again.
const { rememberDerived } = await import("../../files/derivedCache");
const { forgetOperations } = await import("../../../../workbench/operations/operations");

const shadow = (over: Partial<Extract<WorkspaceDerived, { present: true }>> = {}): WorkspaceDerived => ({
    present: true,
    path: `docs/spec.docx`,
    content: `# Quarterly plan\n\nShip the derivers.`,
    deriver: `docx v1`,
    derivedAt: new Date().toISOString(),
    notes: [],
    tokens: 1200,
    truncated: false,
    stale: false,
    state: `idle`,
    ...over,
});

// A file with no text yet.
const nothing = (over: Partial<Extract<WorkspaceDerived, { present: false }>> = {}): WorkspaceDerived => ({
    present: false,
    path: `bundle.zip`,
    derivable: true,
    state: `idle`,
    ...over,
});

const draw = mounting();
const mount = (path: string | Ref<string>, only = false): HTMLElement =>
    draw(() => h(DerivedTextView, { path: unref(path), downloadable: true, only }), {}, { plugins: [(app) => app.use(PrimeVue)] });
const button = (element: Element, label: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll(`button`)].find((node) => node.textContent?.includes(label));

// The read resolves on the microtask queue; two ticks let the render that follows it land.
const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
    await nextTick();
};

beforeEach(() => {
    derived.mockClear();
    derivedEpoch.value = 0;
    answers.read = nothing();
    answers.derive = undefined;
    answers.hold = false;
    release = undefined;
    refuse = undefined;
    resetSandboxScope();
    forgetOperations();
});

// Reopening a file whose text exists used to blank the pane and spin until the daemon answered, which reads as the
// file being derived all over again.
it(`paints the text this tab already read before the daemon answers, and still takes the answer`, async () => {
    rememberDerived(`docs/spec.docx`, shadow());
    answers.hold = true;
    const element = mount(`docs/spec.docx`);
    await settle();
    expect(element.textContent).toContain(`Ship the derivers.`);
    expect(element.querySelector(`[data-icon="spinner"]`)).toBeNull();
    release?.(shadow({ content: `Ship the viewers.`, stale: true }));
    await settle();
    expect(element.textContent).toContain(`Ship the viewers.`);
    expect(element.textContent).toContain(`changed after its text was made`);
});

// A read answering after the pane moved on started rendering the file it was for under the file on show, and dropped
// the read of the file on show.
it(`leaves the file on show alone when a slow read for the one before it lands`, async () => {
    const path = ref(`first.zip`);
    answers.hold = true;
    const element = mount(path);
    await settle();
    const landFirst = release;
    path.value = `docs/spec.docx`;
    await settle();
    const landSecond = release;
    landFirst?.(nothing({ path: `first.zip` }));
    await settle();
    landSecond?.(shadow());
    await settle();
    expect(derived).not.toHaveBeenCalled();
    expect(element.textContent).toContain(`Ship the derivers.`);
});

it(`shows every cap the derivation hit, so cut text cannot read as the whole document`, async () => {
    answers.read = shadow({ notes: [`sheet "Orders": showing 200 of 4,000 rows`] });
    const element = mount(`books/orders.xlsx`);
    await settle();
    button(element, `1 note from the conversion`)?.click();
    await settle();
    expect(element.textContent).toContain(`showing 200 of 4,000 rows`);
});

// Opening the file IS the request, and nothing renders in the background: a file nobody has read is read on open, and
// one older than its file is refreshed by the reader looking at it, or it stays stale for good.
it.each([
    [`nobody has read yet`, nothing()],
    [`that changed after its text was made`, shadow({ stale: true, content: `# Old plan` })],
])(`renders a file %s on open, without being told to`, async (_, read) => {
    answers.read = read;
    answers.derive = shadow({ content: `# New plan` });
    const element = mount(read.path);
    await settle();
    expect(derived).toHaveBeenCalledWith(read.path);
    expect(element.textContent).toContain(`New plan`);
    expect(element.textContent).not.toContain(`changed after its text was made`);
});

// Another reader's run is already rendering this file, and a second child process would compete with it.
it(`leaves a file another reader is rendering to that run, and picks its text up when it lands`, async () => {
    answers.read = nothing({ state: `deriving` });
    const element = mount(`bundle.zip`);
    await settle();
    expect(element.textContent).toContain(`being read`);
    // What a `derivedChanged` frame does: the rendering lands where the watcher does not look, so the source file's own
    // epoch never moves.
    answers.read = shadow({ path: `bundle.zip`, content: `- Archive: zip` });
    derivedEpoch.value = 1;
    await settle();
    expect(element.textContent).toContain(`Archive: zip`);
    expect(derived).not.toHaveBeenCalled();
});

// The pane re-reads on every rendering that lands, and each of those would otherwise spawn the same fruitless work.
it(`asks for one version of a file to be read exactly once, and says why nothing came of it`, async () => {
    answers.derive = nothing({ path: `tool.bin`, reason: `unsupported` });
    const element = mount(`tool.bin`);
    await settle();
    answers.read = answers.derive;
    derivedEpoch.value = 1;
    await settle();
    expect(derived).toHaveBeenCalledTimes(1);
    expect(element.textContent).toContain(`unsupported`);
});

// The rendering is the file's, not the pane's: a reason that went with the pane that asked was never said again.
it(`keeps a rendering, and why it failed, for the pane opened again over the file`, async () => {
    mount(`scans/deed.pdf`);
    // The open's read answers at once; the rendering it asks for next is held.
    answers.hold = true;
    await settle();
    draw.unmount();

    answers.hold = false;
    const element = mount(`scans/deed.pdf`);
    await settle();
    expect(element.textContent).toContain(`Reading this file and writing its text`);
    refuse?.(new Error(`The OCR worker ran out of memory.`));
    await settle();
    expect(derived).toHaveBeenCalledTimes(1);
    expect(element.textContent).toContain(`The OCR worker ran out of memory.`);
});

it.each([[`broken`], [`undeliverable`]] as const)(`offers the bytes, and no rendering that would fail, when the renderer is %s`, async (state) => {
    answers.read = nothing({ derivable: false, state });
    const element = mount(`bundle.zip`);
    await settle();
    expect([button(element, `Render as text`), button(element, `Download`) === undefined]).toEqual([undefined, false]);
});

it.each([[`broken`], [`undeliverable`]] as const)(`says a file with no view of its own cannot be shown when the renderer is %s`, async (state) => {
    answers.read = nothing({ derivable: false, state });
    const [beside, alone] = [mount(`bundle.zip`), mount(`bundle.zip`, true)];
    await settle();
    expect([beside.textContent?.includes(`Preview isn't available`), alone.textContent?.includes(`Preview isn't available`)]).toEqual([false, true]);
});
