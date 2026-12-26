// What stands in a file's pane until its editor does. The session's first file waited 2-3 seconds on a slow phone, its
// text in hand all along: Monaco, then a grammar, then the editor, and a placeholder the whole time.
import "@intentic/testing/dom";
import type * as Monaco from "monaco-editor-core";
import { waitFor } from "@intentic/testing/bun";
import { mounting } from "../../../../testing/mounting";

Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({
        matches: query.includes(`pointer: coarse`),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    }),
    configurable: true,
});

const steps: string[] = [];
let monacoAnswers: () => void = () => undefined;
const disposable = { dispose: () => undefined };
// An editor that answers whatever it is asked with something disposable: what is asserted is when it is made.
const editor = new Proxy(
    {},
    { get: (_, name) => () => (name === `saveViewState` ? null : { ...disposable, set: () => undefined, clear: () => undefined }) },
);
const model = { dispose: () => undefined, updateOptions: () => undefined, getValue: () => `` };
// SAFETY: CodeView reads only these three off Monaco on the way to a read-only editor.
const monaco = {
    editor: {
        createModel: (_text: string, lang?: string) => {
            steps.push(`model in ${lang ?? `plain text`}`);
            return model;
        },
        create: () => editor,
        setModelLanguage: (_model: unknown, lang: string) => void steps.push(`coloured as ${lang}`),
    },
} as unknown as typeof Monaco;

let warm = false;
jest.doMock("../../files/useMonaco", () => ({
    useMonaco: () => ({
        ensureMonaco: () => new Promise((resolve) => (monacoAnswers = () => resolve(monaco))),
        ensureLanguage: async (_monaco: unknown, lang?: string) => lang,
        isWarm: () => warm,
    }),
    bindEditorKey: () => disposable,
    editorType: () => ({ fontSize: 13, lineHeight: 20 }),
    watchEditorType: () => undefined,
}));

const { default: CodeView } = await import("../CodeView.vue");
const mount = mounting();

const CODE = `const first = 1;\nconst second = 2;\n`;
const words = (host: Element): string => (host.textContent ?? ``).replace(/\u200B/g, ``);

beforeEach(() => {
    steps.length = 0;
    warm = false;
});

it(`shows the file's own words under a finger while the editor loads, then the editor, then its colours`, async () => {
    const host = mount(CodeView, { code: CODE, lang: `typescript`, path: `a.ts` });
    expect(words(host)).toContain(`const first = 1;`);
    expect(words(host)).toContain(`const second = 2;`);
    await waitFor(() => {
        monacoAnswers();
        expect(steps).toEqual([`model in plain text`, `coloured as typescript`]);
    });
    expect(words(host)).not.toContain(`const first`);
});

it(`keeps the top of the file to itself where the reader asked for a line of it`, () => {
    const host = mount(CodeView, { code: CODE, lang: `typescript`, path: `b.ts`, scrollToLine: { line: 2, seq: 1 } });
    expect(words(host)).not.toContain(`const first`);
});

it(`opens coloured at once where the editor and the grammar are there already`, async () => {
    warm = true;
    const host = mount(CodeView, { code: CODE, lang: `typescript`, path: `c.ts` });
    expect(words(host)).not.toContain(`const first`);
    await waitFor(() => {
        monacoAnswers();
        expect(steps).toEqual([`model in typescript`]);
    });
});
