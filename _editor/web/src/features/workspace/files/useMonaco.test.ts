const highlighter = { ensureLang: jest.fn() };
const diagnostics = { reportClient: jest.fn(), describeError: jest.fn(() => ({ message: `boom`, fields: {} })) };
const appUpdate = { reportIncompleteBundle: jest.fn() };

// Listed by hand rather than spread over the barrel: pulling it in here would cost mermaid, shiki and vue-flow.
jest.doMock("@intentic/ui", () => ({
    useHighlighter: () => highlighter,
    useTheme: () => ({ scheme: { value: `light` } }),
}));

// The editors' type follows the app's base text size, and their colours follow the scheme; both are facts about
// a document, and these cases are about grammar registration, so they run without one. Stubbed on the SUBPATHS,
// which is how the modules under test reach them: a plain state module takes the kit's own entry point rather
// than the barrel, so that holding a preference does not drag mermaid, shiki and vue-flow in with it.
jest.doMock("@intentic/ui/text-size", () => ({ useTextSize: () => ({ scale: { value: 1 } }) }));
jest.doMock("@intentic/ui/theme", () => ({ useTheme: jest.fn() }));
// The two app-wide channels a failure reaches, stubbed because the real ones talk to the daemon and to the
// notification host: what matters here is that a grammar that never arrived reaches both.
jest.doMock("../../../app/clientDiagnostics", () => diagnostics);
// Every chunk Monaco needs arrives through the kit's one loader; stubbed so a case can make it fail.
const chunk = { loadChunk: jest.fn((): Promise<unknown> => Promise.reject(new TypeError(`Failed to fetch dynamically imported module`))) };
jest.doMock("@intentic/ui/chunk", () => chunk);
jest.doMock("../../../app/appUpdate", () => appUpdate);

const { bindEditorKey, closeDiffEditor, useMonaco } = await import("./useMonaco");

const monaco = {
    languages: {
        getLanguages: jest.fn(() => []),
        register: jest.fn(),
    },
};

describe(`ensureLanguage`, () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it(`falls back to plaintext when a lazy grammar chunk fails`, async () => {
        highlighter.ensureLang.mockRejectedValueOnce(new Error(`stale grammar chunk`));

        await expect(useMonaco().ensureLanguage(monaco as never, `markdown`)).resolves.toBeUndefined();
        expect(monaco.languages.register).not.toHaveBeenCalled();
    });

    it(`reports the failure, since plain text is also what a language we ship nothing for looks like`, async () => {
        highlighter.ensureLang.mockRejectedValueOnce(new Error(`stale grammar chunk`));

        await useMonaco().ensureLanguage(monaco as never, `markdown`);

        expect(diagnostics.reportClient).toHaveBeenCalledWith(`editor.grammar-unreachable`, expect.stringContaining(`markdown`), {
            level: `warn`,
            fields: { lang: `markdown` },
        });
    });

    // The browser will not fetch that module again in this document, so reopening the file cannot fix it and the
    // reader is owed the one action that can.
    it(`offers the reload, since nothing in this page can fetch that chunk again`, async () => {
        highlighter.ensureLang.mockRejectedValueOnce(new Error(`stale grammar chunk`));

        await useMonaco().ensureLanguage(monaco as never, `markdown`);

        expect(appUpdate.reportIncompleteBundle).toHaveBeenCalledTimes(1);
    });

    it(`keeps quiet about a language it ships no grammar for, which is not a failure`, async () => {
        highlighter.ensureLang.mockResolvedValueOnce(undefined);

        await expect(useMonaco().ensureLanguage(monaco as never, `cuneiform`)).resolves.toBeUndefined();
        expect(diagnostics.reportClient).not.toHaveBeenCalled();
        expect(appUpdate.reportIncompleteBundle).not.toHaveBeenCalled();
    });
});

describe(`ensureMonaco`, () => {
    // A cached rejection used to leave the code editor dead until the tab was closed: every file opened after one failed
    // load replayed it without asking the network again.
    it(`forgets a failed load, so the next file opened fetches the editor again`, async () => {
        chunk.loadChunk.mockClear();
        await expect(useMonaco().ensureMonaco()).rejects.toThrow(`dynamically imported module`);
        expect(chunk.loadChunk.mock.calls.length).toBe(3);

        await expect(useMonaco().ensureMonaco()).rejects.toThrow(`dynamically imported module`);
        expect(chunk.loadChunk.mock.calls.length).toBe(6);
    });
});

describe(`bindEditorKey`, () => {
    // Stands in for the page's one registry of commands and keys.
    const page = () => {
        const live: string[] = [];
        const take = (entry: string) => {
            live.push(entry);
            return { dispose: () => void live.splice(live.indexOf(entry), 1) };
        };
        const editor = {
            addCommand: ({ id }: { id: string }) => take(`command ${id}`),
            addKeybindingRule: ({ command, when }: { command: string; when: string }) => take(`key ${command} when ${when}`),
        };
        return { live, monaco: { editor } };
    };
    const pane = (id: string) => ({ getId: () => id });

    it(`answers only for the editors it is bound to`, () => {
        const { live, monaco: monacoPage } = page();
        bindEditorKey(monacoPage as never, [pane(`code:1`), pane(`code:2`)] as never, 65, () => undefined);
        expect(live).toEqual([
            `command intentic.editorKey.65.code:1`,
            `key intentic.editorKey.65.code:1 when editorId == 'code:1' || editorId == 'code:2'`,
        ]);
    });

    it(`leaves nothing in the page once disposed`, () => {
        const { live, monaco: monacoPage } = page();
        const file = bindEditorKey(monacoPage as never, [pane(`code:1`)] as never, 65, () => undefined);
        const other = bindEditorKey(monacoPage as never, [pane(`code:2`)] as never, 65, () => undefined);
        file.dispose();
        expect(live.every((entry) => entry.includes(`code:2`))).toBe(true);
        other.dispose();
        expect(live).toEqual([]);
    });
});

describe(`closeDiffEditor`, () => {
    it(`takes the texts off the editor before disposing it, then disposes them`, () => {
        const done: string[] = [];
        const side = (name: string) => ({ dispose: () => void done.push(name) });
        let model: { original: unknown; modified: unknown } | null = { original: side(`original`), modified: side(`modified`) };
        const editor = {
            getModel: () => model,
            setModel: (next: null) => {
                model = next;
                done.push(`unset`);
            },
            dispose: () => void done.push(`editor`),
        };
        closeDiffEditor(editor as never);
        expect(done).toEqual([`unset`, `editor`, `original`, `modified`]);
    });
});
