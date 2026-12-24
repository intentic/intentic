// What a reviewer of a changed document reads: the marks over the text, the verdict when the text did not move, and the
// reason when a version could not be rendered.
import "@intentic/testing/dom";
import type { DerivedDiff } from "@intentic/sandbox-contract/schemas/diff";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { mounting } from "../../../../testing/mounting";
import { forgetOperations } from "../../../../workbench/operations/operations";

let answer: () => Promise<DerivedDiff>;
const read = jest.fn(() => answer());
// Snapshotted before the mock replaces the module, since a namespace is a live binding.
const realDerivedDiff = { ...(await import("../derivedDiff")) };
jest.doMock("../derivedDiff", () => ({ ...realDerivedDiff, readDerivedDiff: read }));
const { default: DerivedDiffView } = await import("../DerivedDiffView.vue");

const side = (content: string, notes: string[] = []): DerivedDiff["after"] => ({ present: true, content, deriver: `docx v1`, notes, truncated: false });

const mount = mounting();
const sides = jest.fn();
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const open = async (path: string, diff?: DerivedDiff): Promise<HTMLElement> => {
    if (diff !== undefined) {
        answer = () => Promise.resolve(diff);
    }
    const source = { source: `working`, repo: `root`, side: `unstaged`, path } as const;
    const element = mount(DerivedDiffView, { path, source, onSides: sides }, { plugins: [(app) => app.use(PrimeVue)] });
    await turn();
    return element;
};
const button = (element: Element, label: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll(`button`)].find((each) => each.textContent?.includes(label));
const marks = (element: Element): string[] => [...element.querySelectorAll(`del, ins`)].map((mark) => mark.textContent ?? ``);

beforeEach(() => {
    read.mockClear();
    forgetOperations();
});

const table = `## Sheet1\n\n| a |\n| --- |\n| 1 |`;
it.each([
    [`the marks over a changed text`, `brief.docx`, { before: side(`We open at nine.`), after: side(`We open at eight.`) }, [`nine`, `eight`], false],
    [`an added file as one added text`, `new.pdf`, { after: side(`A fresh page.`) }, [`A fresh page.`], false],
    [`that the text is the same rather than no marks at all`, `same.docx`, { before: side(`Hello.`), after: side(`Hello.`) }, [], true],
    [`the same over a spreadsheet's grid`, `same.xlsx`, { before: side(table), after: side(table) }, [], true],
])(`shows %s`, async (_, path, diff, marked, unchanged) => {
    const element = await open(path, diff);
    expect([marks(element), element.textContent?.includes(`The text is the same in both versions`)]).toEqual([marked, unchanged]);
});

it(`folds the conversions' caveats to a count, and opens them tagged with the side that hit each`, async () => {
    const element = await open(`styled.docx`, { before: side(`Hello.`, [`a picture was left out`, `3 styles`]), after: side(`Hi.`, [`a picture was left out`, `2 styles`]) });
    button(element, `3 notes from the conversion`)?.click();
    await nextTick();
    const items = [...element.querySelectorAll(`li`)].map((item) => [...item.querySelectorAll(`span`)].map((span) => span.textContent?.trim()));
    expect(items).toEqual([[`a picture was left out`], [`before`, `3 styles`], [`after`, `2 styles`]]);
});

it(`names the version nothing could read, and offers the other reading in its place`, async () => {
    const element = await open(`odd.docx`, { before: { present: false, reason: `not a zip` }, after: side(`Fine.`) });
    expect(element.textContent).toContain(`The before version of odd.docx could not be read as text: not a zip.`);
    button(element, `Show both versions instead`)?.click();
    expect([marks(element), sides.mock.calls.length]).toEqual([[], 1]);
});

it(`shows a failed call as an error with a retry, not an empty diff`, async () => {
    answer = () => Promise.reject(new Error(`Request failed (503).`));
    const element = await open(`down.docx`);
    expect(element.textContent).toContain(`Request failed (503).`);
    answer = () => Promise.resolve({ before: side(`One.`), after: side(`Two.`) });
    button(element, `Try again`)?.click();
    await turn();
    expect(marks(element)).toEqual([`One.`, `Two.`]);
});

// The pane used to hold the render itself: it said "coming back to this file finds it", and coming back asked for the
// whole render again.
it.each([[`before`], [`after`]])(`finds a render that ends %s its pane is opened again, without asking twice`, async (when) => {
    let land: (diff: DerivedDiff) => void = () => undefined;
    answer = () => new Promise((resolve) => (land = resolve));
    await open(`${when}.pdf`);
    mount.unmount();
    const finish = async (): Promise<void> => {
        land({ before: side(`Draft.`), after: side(`Final.`) });
        await turn();
    };
    if (when === `before`) {
        await finish();
    }
    const again = await open(`${when}.pdf`);
    if (when === `after`) {
        expect(again.textContent).toContain(`Rendering both versions as text`);
        await finish();
    }
    expect([marks(again), read.mock.calls.length]).toEqual([[`Draft.`, `Final.`], 1]);
});
