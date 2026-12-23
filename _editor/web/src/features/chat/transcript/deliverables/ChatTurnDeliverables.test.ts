// The row of documents a finished turn ends on: one chip per document, named with what kind it is, a press opening the
// file where the chat opens files, and a web page asked for rendered rather than as its source.
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { IconStub } from "@intentic/ui/testing";
import { CHAT_SURFACE, type ChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { htmlPreviewed, setHtmlPreviewed } from "../../../../models/workspace/viewers/htmlPreviewed";
import type { ChatDeliverable } from "./deliverables";

// The conversation's results as the daemon serves them (resultFiles.ts), so a press here is a call to read, not a fetch.
const read = jest.fn(async (_id: string, _path: string, _at?: string): Promise<Blob> => new Blob([`%PDF`], { type: `application/pdf` }));
const saved = jest.fn(async (_id: string, _path: string, _at?: string): Promise<void> => undefined);
jest.doMock(`../../../../models/workspace/viewers/resultFiles`, () => ({ readResult: read, saveResult: saved }));
const { default: ChatTurnDeliverables } = await import(`./ChatTurnDeliverables.vue`);
const { settleShareLink, shareLinkAsk } = await import(`../../../../models/share-links/shareLinkAsk`);

let app: App | undefined;
const opened = jest.fn<(path: string, line?: number) => void>();

const mount = (
    deliverables: readonly ChatDeliverable[],
    surface: ChatSurface = { imageUrl: () => undefined, openFile: opened },
    live = false,
): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatTurnDeliverables, { deliverables, live }) });
    // The document over the chat is a dialog, which needs PrimeVue's config.
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(CHAT_SURFACE, surface);
    app.mount(element);
    return element;
};

const buttons = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`button`)];
// The chips themselves, without the presses beside them.
const chips = (element: HTMLElement): HTMLButtonElement[] => buttons(element).filter((button) => button.getAttribute(`aria-label`)?.startsWith(`Open `));

const made = (...paths: string[]): ChatDeliverable[] =>
    paths.map((path) => ({ path, kind: path.endsWith(`.pptx`) ? `pptx` : path.endsWith(`.html`) ? `html` : `pdf`, turnId: 1 }));

beforeEach(() => {
    opened.mockClear();
    read.mockClear();
    saved.mockClear();
    setHtmlPreviewed(`site/index.html`, false);
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

describe(`ChatTurnDeliverables`, () => {
    // A turn still writing its documents lists them from the first write, each saying it is being written, and one
    // opened then follows the agent's copy as it changes (FileViewer).
    it(`says a document is being written while its turn still writes it, and opens it all the same`, () => {
        const element = mount(made(`board/Q3 deck.pptx`), undefined, true);
        expect(element.textContent).toContain(`Slide deck · being written`);
        buttons(element)[0]!.click();
        expect(opened).toHaveBeenCalledWith(`board/Q3 deck.pptx`);
    });

    it(`names each document by its file and says what kind it is`, () => {
        const element = mount(made(`board/Q3 deck.pptx`, `board/minutes.pdf`));
        expect(chips(element).map((button) => button.getAttribute(`aria-label`))).toEqual([`Open Q3 deck.pptx, Slide deck`, `Open minutes.pdf, PDF`]);
        expect(chips(element).map((button) => [...button.querySelectorAll(`span span`)].map((line) => line.textContent))).toEqual([
            [`Q3 deck.pptx`, `Slide deck`],
            [`minutes.pdf`, `PDF`],
        ]);
    });

    it(`a press opens the document by its workspace path`, () => {
        buttons(mount(made(`board/minutes.pdf`)))[0]?.click();
        expect(opened.mock.calls).toEqual([[`board/minutes.pdf`]]);
        expect(htmlPreviewed(`board/minutes.pdf`)).toBe(false);
    });

    it(`a web page is asked for rendered before it opens`, () => {
        buttons(mount(made(`site/index.html`)))[0]?.click();
        expect(htmlPreviewed(`site/index.html`)).toBe(true);
        expect(opened.mock.calls).toEqual([[`site/index.html`]]);
    });

    it(`where nothing can be opened, the documents are still listed and nothing is pressable`, () => {
        const [chip] = buttons(mount(made(`deck.pptx`), { imageUrl: () => undefined }));
        expect(chip?.disabled).toBe(true);
        expect(chip?.textContent).toContain(`deck.pptx`);
    });

    it(`where the chat reaches the conversation's results, each document downloads and prints too, and still opens in the viewer`, async () => {
        const element = mount(made(`board/minutes.pdf`), { imageUrl: () => undefined, openFile: opened, resultConversation: () => `c1`, resultBox: () => `box` });
        expect(buttons(element).map((button) => button.getAttribute(`aria-label`))).toEqual([
            `Open minutes.pdf, PDF`,
            `Share minutes.pdf`,
            `Download minutes.pdf`,
            `Print minutes.pdf`,
        ]);
        buttons(element)[0]?.click();
        expect(opened.mock.calls).toEqual([[`board/minutes.pdf`]]);
        buttons(element)[2]?.click();
        await Promise.resolve();
        expect(saved.mock.calls).toEqual([[`c1`, `board/minutes.pdf`, `box`]]);
    });

    it(`a reader with no Files to open it in (a guest) gets the document over the chat instead`, async () => {
        const element = mount(made(`board/minutes.pdf`), { imageUrl: () => undefined, openFile: opened, resultConversation: () => `c1`, resultsInPlace: () => true });
        buttons(element)[0]?.click();
        await Promise.resolve();
        expect(opened).not.toHaveBeenCalled();
        expect(read.mock.calls[0]?.slice(0, 2)).toEqual([`c1`, `board/minutes.pdf`]);
    });

    it(`a published page, which reaches neither the conversation nor the workspace, offers no download, print or share`, () => {
        const element = mount(made(`board/minutes.pdf`), { imageUrl: () => undefined });
        expect(buttons(element)).toHaveLength(1);
    });

    // The link opens while the sandbox is off, for whoever the document was made for (models/share-links).
    it(`a reader with Files shares a document as a link from the shell's panel, hung off the chip's Share; a guest is not offered it`, () => {
        const share = (element: HTMLElement): HTMLButtonElement | undefined =>
            buttons(element).find((button) => button.getAttribute(`aria-label`) === `Share minutes.pdf`);
        const press = share(mount(made(`board/minutes.pdf`)));
        press?.click();
        expect(shareLinkAsk.value?.target).toEqual({ source: { kind: `file`, path: `board/minutes.pdf` } });
        expect(shareLinkAsk.value?.anchor).toBe(press);
        // A second press on the same Share puts the panel away, as a popover's button does.
        press?.click();
        expect(shareLinkAsk.value).toBeUndefined();
        settleShareLink();
        app?.unmount();
        const guest = mount(made(`board/minutes.pdf`), { imageUrl: () => undefined, openFile: opened, resultConversation: () => `c1`, resultsInPlace: () => true });
        expect(share(guest)).toBeUndefined();
    });

    // A file that only lies in the artifacts folder: opened in Files, which has the rest, and by nobody without them.
    it(`a file left in the artifacts folder is one press to open, and is not shown to a guest`, () => {
        const files: ChatDeliverable[] = [{ path: `${ARTIFACTS_DIR}audit/report.md`, kind: `markdown`, left: true, turnId: 1 }];
        const element = mount(files, { imageUrl: () => undefined, openFile: opened, resultConversation: () => `c1` });
        expect(buttons(element).map((button) => button.getAttribute(`aria-label`))).toEqual([`Open report.md, Markdown`]);
        buttons(element)[0]?.click();
        expect(opened.mock.calls).toEqual([[`${ARTIFACTS_DIR}audit/report.md`]]);
        app?.unmount();
        const guest = mount(files, { imageUrl: () => undefined, openFile: opened, resultConversation: () => `c1`, resultsInPlace: () => true });
        expect(guest.querySelector(`section`)).toBeNull();
    });

    it(`past six, the last six written stand and a press shows the rest`, async () => {
        const element = mount(made(...Array.from({ length: 9 }, (_, index) => `out/part-${index + 1}.pdf`)), { imageUrl: () => undefined });
        expect(chips(element).map((chip) => chip.querySelector(`span span`)?.textContent)).toEqual([4, 5, 6, 7, 8, 9].map((part) => `part-${part}.pdf`));
        const more = buttons(element).at(-1)!;
        expect(more.textContent?.trim()).toBe(`+3 more`);
        more.click();
        await nextTick();
        expect(chips(element)).toHaveLength(9);
        expect(buttons(element)).toHaveLength(9);
    });
});
