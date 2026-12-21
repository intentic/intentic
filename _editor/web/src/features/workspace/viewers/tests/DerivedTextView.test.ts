// What a reader actually sees of a file's rendered text: the text, and the three things that make it trustworthy — which
// reader made it, what it had to cut, and whether the file has moved on since. Asserted in the DOM, since "shown
// with the text" rather than "carried in the response" is the whole point of this surface.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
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

let app: App | undefined;
const mount = (props: { path: string; downloadable?: boolean }): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(DerivedTextView, props) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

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
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

describe(`DerivedTextView`, () => {
    it(`shows the text under the provenance of what made it`, async () => {
        answers.read = shadow();
        const element = mount({ path: `docs/spec.docx` });
        await settle();
        expect(element.textContent).toContain(`Derived text`);
        expect(element.textContent).toContain(`docx v1`);
        expect(element.textContent).toContain(`Quarterly plan`);
        expect(element.textContent).toContain(`Ship the derivers.`);
    });

    // Reopening a file whose text exists used to blank the pane and spin until the daemon answered, which reads as the
    // file being derived all over again. It is not: a rendering is keyed by the source's content hash and reused.
    it(`paints the text this tab already read before the daemon answers again`, async () => {
        rememberDerived(`docs/spec.docx`, shadow());
        answers.hold = true;
        const element = mount({ path: `docs/spec.docx` });
        await settle();
        expect(element.textContent).toContain(`Quarterly plan`);
        expect(element.querySelector(`[data-icon="spinner"]`)).toBeNull();
        // The read still lands, and still wins: a file that did change corrects itself behind the text it painted.
        release?.(shadow({ content: `# Quarterly plan\n\nShip the viewers.`, stale: true }));
        await settle();
        expect(element.textContent).toContain(`Ship the viewers.`);
        expect(element.textContent).toContain(`changed after its text was made`);
    });

    // A wait with no words on it is read as a failure, and this one can legitimately run for a minute on a scan.
    it(`says what a derivation is doing, and how long it has been doing it`, async () => {
        const element = mount({ path: `scans/contract.pdf` });
        await settle();
        answers.hold = true;
        const button = [...element.querySelectorAll(`button`)].find((node) => node.textContent?.includes(`Render as text`));
        button?.click();
        await settle();
        expect(element.querySelector(`[data-icon="spinner"]`)).not.toBeNull();
        expect(element.textContent).toContain(`Reading this file and writing its text`);
        expect(element.textContent).toContain(`recognised a page at a time`);
        // Never the thing that does not happen: fileq reads a recording's duration and tags, it does not transcribe it.
        expect(element.textContent).not.toContain(`transcrib`);
        expect(element.textContent).toContain(`0s`);
        release?.(shadow({ path: `scans/contract.pdf`, content: `# Contract` }));
        await settle();
        expect(element.textContent).toContain(`Contract`);
    });

    it(`shows every cap the derivation hit, so cut text cannot read as the whole document`, async () => {
        answers.read = shadow({ notes: [`sheet "Orders": showing 200 of 4,000 rows`] });
        const element = mount({ path: `books/orders.xlsx` });
        await settle();
        // Folded to its count above the text, opened on a press.
        expect(element.textContent).toContain(`1 note from the conversion`);
        expect(element.textContent).not.toContain(`showing 200 of 4,000 rows`);
        [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`from the conversion`))?.click();
        await settle();
        expect(element.textContent).toContain(`showing 200 of 4,000 rows`);
    });

    it(`says so when the file changed after its text was made`, async () => {
        answers.read = shadow({ stale: true });
        const element = mount({ path: `docs/spec.docx` });
        await settle();
        expect(element.textContent).toContain(`changed after its text was made`);
    });

    // Opening the file IS the request. This used to stop at an empty pane with a button on it, which asked a reader
    // who had already said what they wanted to say it again — for work that takes a few hundred milliseconds.
    it(`reads a file nobody has read yet on open, rather than asking to be told to`, async () => {
        answers.derive = shadow({ path: `bundle.zip`, content: `- Archive: zip`, deriver: `archive+tar v1` });
        const element = mount({ path: `bundle.zip` });
        await settle();
        expect(derived).toHaveBeenCalledWith(`bundle.zip`);
        expect(element.textContent).toContain(`Archive: zip`);
        expect(element.textContent).not.toContain(`Nothing has read this file yet`);
    });

    // Nothing renders in the background, so a rendering older than its file is refreshed by the reader looking at it,
    // or it stays stale for good.
    it(`refreshes a rendering older than its file on open, since nothing else will`, async () => {
        answers.read = shadow({ stale: true, content: `# Old plan` });
        answers.derive = shadow({ content: `# New plan` });
        const element = mount({ path: `docs/spec.docx` });
        await settle();
        expect(derived).toHaveBeenCalledWith(`docs/spec.docx`);
        expect(element.textContent).toContain(`New plan`);
        expect(element.textContent).not.toContain(`changed after its text was made`);
    });

    // The one case that must not derive itself: another reader's run is already rendering this file, and a second child
    // process would compete with the one doing the work. Its landing is what re-reads this pane.
    it(`leaves a file another reader is rendering to that run, and picks its text up when it lands`, async () => {
        answers.read = nothing({ path: `bundle.zip`, state: `deriving` });
        const element = mount({ path: `bundle.zip` });
        await settle();
        expect(derived).not.toHaveBeenCalled();
        expect(element.textContent).toContain(`being read`);
        // What a `derivedChanged` frame does: the rendering lands where the watcher does not look, so the source
        // file's own epoch never moves. Without this trigger the pane would sit on the empty state indefinitely.
        answers.read = shadow({ path: `bundle.zip`, content: `- Archive: zip`, deriver: `archive+tar v1` });
        derivedEpoch.value = 1;
        await settle();
        expect(element.textContent).toContain(`Archive: zip`);
        expect(derived).not.toHaveBeenCalled();
    });

    // A file that renders to nothing answers once. The pane re-reads on every rendering that lands, and each of those
    // would otherwise spawn the same fruitless work again.
    it(`asks for one version of a file to be read exactly once`, async () => {
        answers.derive = nothing({ path: `tool.bin`, reason: `unsupported` });
        const element = mount({ path: `tool.bin` });
        await settle();
        expect(derived).toHaveBeenCalledTimes(1);
        answers.read = nothing({ path: `tool.bin`, reason: `unsupported` });
        derivedEpoch.value = 1;
        await settle();
        expect(derived).toHaveBeenCalledTimes(1);
        // And says what happened, rather than claiming nothing has read a file this pane just had read.
        expect(element.textContent).toContain(`no text came out of it`);
        expect(element.textContent).toContain(`unsupported`);
        // There is no switch to point at: a file has text once someone opens it.
        expect(element.textContent).not.toContain(`Settings → Agent`);
    });

    // The rendering is the file's, not the pane's, and a version is asked for once: a reason that went with the pane
    // that asked was never said again. The pane opened again finds it still under way, then why it failed.
    it(`keeps a rendering, and why it failed, for the pane opened again over the file`, async () => {
        answers.read = nothing({ path: `scans/deed.pdf` });
        mount({ path: `scans/deed.pdf` });
        // The open's read answers at once; the rendering it asks for next is held.
        answers.hold = true;
        await settle();
        expect(derived).toHaveBeenCalledTimes(1);
        app?.unmount();
        document.body.innerHTML = ``;

        answers.hold = false;
        const element = mount({ path: `scans/deed.pdf` });
        await settle();
        expect(element.textContent).toContain(`Reading this file and writing its text`);
        refuse?.(new Error(`The OCR worker ran out of memory.`));
        await settle();
        expect(derived).toHaveBeenCalledTimes(1);
        expect(element.textContent).toContain(`The OCR worker ran out of memory.`);
    });

    it(`blames the sandbox, not the file, when the renderer is missing, and offers nothing that would fail`, async () => {
        answers.read = nothing({
            path: `docs/spec.docx`,
            derivable: false,
            state: `broken`,
        });
        const element = mount({ path: `docs/spec.docx`, downloadable: true });
        await settle();
        expect(element.textContent).toContain(`no renderer installed`);
        const labels = [...element.querySelectorAll(`button`)].map((node) => node.textContent?.trim());
        expect(labels.some((label) => label?.includes(`Render as text`))).toBe(false);
    });

    it(`offers the bytes, and no rendering, for a format nothing can read`, async () => {
        answers.read = nothing({ path: `tool.exe`, derivable: false, state: `undeliverable` });
        const element = mount({ path: `tool.exe`, downloadable: true });
        await settle();
        const labels = [...element.querySelectorAll(`button`)].map((node) => node.textContent?.trim());
        expect(labels.some((label) => label?.includes(`Render as text`))).toBe(false);
        expect(labels.some((label) => label?.includes(`Download`))).toBe(true);
    });
});
