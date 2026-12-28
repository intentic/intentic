import "@intentic/testing/dom";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, type Ref, ref } from "vue";
import type { ViewScope } from "../../../../app/workspaceScope";
import { CHAT_SURFACE, type ChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { htmlPreviewed, setHtmlPreviewed } from "../../../../models/workspace/viewers/htmlPreviewed";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import type { ChatDeliverable } from "./deliverables";

// The documents a finished turn ends on, and where each press on one leads for who is reading: the owner opens it in the
// viewer, a guest over the chat, and a published page nowhere.

const read = jest.fn(async (_id: string, _path: string, _at?: string): Promise<Blob> => new Blob([`%PDF`], { type: `application/pdf` }));
const saved = jest.fn(async (_id: string, _path: string, _at?: string): Promise<void> => undefined);
jest.doMock(`../../../../models/workspace/viewers/resultFiles`, () => ({ readResult: read, saveResult: saved }));
// A tile's picture and title come from the sandbox (pageTiles.test.ts); here only which pages are asked for.
const forgotten = jest.fn<(scope: ViewScope, path: string) => void>();
jest.doMock(`../../../../models/workspace/viewers/pageTiles`, () => ({
    pageHeading: () => undefined,
    pagePicture: () => ({ url: undefined }),
    forgetPageTile: forgotten,
}));
// Which turn is near enough to draw is the observer's to judge, which this DOM has none of.
jest.doMock(`../../../../models/workspace/home/nearViewport`, () => ({ whenNear: (_el: Element, near: () => void) => near(), stopWaiting: () => undefined }));
const { default: ChatTurnDeliverables } = await import(`./ChatTurnDeliverables.vue`);
const { settleShareLink, shareLinkAsk } = await import(`../../../../models/share-links/shareLinkAsk`);
const { sendToAsk } = await import(`../../../../models/send-to/sendToAsk`);

const opened = jest.fn<(path: string, line?: number) => void>();
const PUBLISHED: ChatSurface = { imageUrl: () => undefined };
const OWNER: ChatSurface = { ...PUBLISHED, openFile: opened, resultConversation: () => `c1`, resultBox: () => `box` };
const GUEST: ChatSurface = { ...OWNER, resultsInPlace: () => true };

const mount = mounting();
// A menu hung off something with no size closes itself (AnchoredOverlay), and nothing here is laid out.
const size = jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 24, 24));
afterAll(() => size.mockRestore());
const PDF: ChatDeliverable = { path: `board/minutes.pdf`, kind: `pdf`, turnId: 1 };
const draw = (deliverables: readonly ChatDeliverable[], surface: ChatSurface, writing?: Ref<ReadonlySet<string> | undefined>) => {
    const Host = defineComponent(() => () => h(ChatTurnDeliverables, { deliverables, writing: writing?.value }));
    const element = mount(Host, {}, { provides: [provided(CHAT_SURFACE, surface)], plugins: [(app) => app.use(PrimeVue)] });
    const buttons = (): HTMLButtonElement[] => [...element.querySelectorAll(`button`)];
    // What stands on it to press, in order, by the first word of each.
    const offers = (): (string | undefined)[] => buttons().filter((button) => !button.disabled).map((button) => button.getAttribute(`aria-label`)?.split(` `)[0]);
    const press = async (offer: string): Promise<HTMLButtonElement> => {
        const button = buttons().find((candidate) => candidate.getAttribute(`aria-label`)?.startsWith(offer))!;
        button.click();
        await nextTick();
        return button;
    };
    // What its ⋯ holds, opened, and the press on one of them.
    const menu = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[role="menuitem"]`)];
    const choose = async (offer: string): Promise<HTMLButtonElement> => {
        const more = await press(`More`);
        menu()
            .find((item) => item.textContent?.trim() === offer)!
            .click();
        await nextTick();
        return more;
    };
    const held = async (): Promise<(string | undefined)[]> => {
        await press(`More`);
        const words = menu().map((item) => item.textContent?.trim());
        await press(`More`);
        return words;
    };
    return { element, buttons, offers, press, choose, held };
};

afterEach(() => {
    for (const calls of [opened, read, saved, forgotten]) {
        calls.mockClear();
    }
    settleShareLink();
    setHtmlPreviewed(`site/index.html`, false);
});

it(`opens a document in the viewer by its path, a web page rendered rather than as its source`, async () => {
    await draw([PDF], OWNER).press(`Open`);
    await draw([{ path: `site/index.html`, kind: `html`, whole: true, turnId: 1 }], OWNER).press(`Open`);
    expect(opened.mock.calls).toEqual([[PDF.path], [`site/index.html`]]);
    expect([htmlPreviewed(PDF.path), htmlPreviewed(`site/index.html`)]).toEqual([false, true]);
});

it(`downloads it from the conversation and box it is in, and sends it from the shell's panel hung off its own ⋯, a link among the ways`, async () => {
    const { offers, held, choose } = draw([PDF], OWNER);
    expect(offers()).toEqual([`Open`, `More`]);
    expect(await held()).toEqual([`Send to…`, `Download`, `Print`]);
    await choose(`Download`);
    expect(saved.mock.calls).toEqual([[`c1`, PDF.path, `box`]]);
    const more = await choose(`Send to…`);
    expect(sendToAsk.value).toMatchObject({ items: [{ source: { kind: `workspace`, paths: [PDF.path] }, name: `minutes.pdf` }] });
    expect(sendToAsk.value?.anchor).toBe(more);
    sendToAsk.value?.link?.();
    expect(shareLinkAsk.value).toMatchObject({ target: { source: { kind: `file`, path: PDF.path } } });
});

it(`says a download that failed`, async () => {
    saved.mockRejectedValueOnce(new Error(`gone`));
    const { element, choose } = draw([PDF], OWNER);
    await choose(`Download`);
    await nextTick();
    expect(element.querySelector(`[role="alert"]`)).not.toBeNull();
});

// A guest has the conversation and no workspace to open or share from.
it(`gives a guest the document over the chat, and nowhere to send it`, async () => {
    const { held, press } = draw([PDF], GUEST);
    expect(await held()).toEqual([`Download`, `Print`]);
    await press(`Open`);
    expect(opened).not.toHaveBeenCalled();
    expect(read.mock.calls[0]?.slice(0, 2)).toEqual([`c1`, PDF.path]);
});

it(`lists a published page's documents with nothing to press`, () => {
    const { element, offers } = draw([PDF], PUBLISHED);
    expect(element.textContent).toContain(`minutes.pdf`);
    expect(offers()).toEqual([]);
});

// Such a file is served with the rest of the workspace, never by the conversation.
it(`opens a file only left in the artifacts folder in the viewer alone, and does not show it to a guest`, () => {
    const files: ChatDeliverable[] = [{ path: `${ARTIFACTS_DIR}audit/report.md`, kind: `markdown`, left: true, turnId: 1 }];
    expect(draw(files, OWNER).offers()).toEqual([`Open`]);
    expect(draw(files, GUEST).element.querySelector(`section`)).toBeNull();
});

it(`stands six of a longer list, and a press shows the rest`, async () => {
    const { element, buttons } = draw(Array.from({ length: 9 }, (_, index) => ({ path: `part-${index}.pdf`, kind: `pdf`, turnId: 1 })), PUBLISHED);
    expect(buttons()).toHaveLength(7);
    expect(element.textContent).toContain(`+3 more`);
    buttons().at(-1)!.click();
    await nextTick();
    expect(buttons()).toHaveLength(9);
});

const SITE: ChatDeliverable[] = [
    { path: `${ARTIFACTS_DIR}audit/index.html`, kind: `html`, turnId: 1 },
    { path: `${ARTIFACTS_DIR}ideas/page.html`, kind: `html`, turnId: 1 },
];

// Three chips read `page.html`, `page.html`, `index.html` (2026-12-24, the owner).
it(`names pages that go by \`index.html\` and \`page.html\` for the folder each is about`, () => {
    const { element } = draw(SITE, OWNER);
    expect([...element.querySelectorAll(`button[aria-label^="Open"]`)].map((button) => button.getAttribute(`aria-label`))).toEqual([
        `Open audit, Web page`,
        `Open ideas, Web page`,
    ]);
});

it(`says "Writing" of the one page being written, offers nothing of it but to watch, and draws it again once it is done`, async () => {
    const writing = ref<ReadonlySet<string> | undefined>(new Set([SITE[1]!.path]));
    const { element, offers } = draw(SITE, OWNER, writing);
    expect(element.textContent?.match(/Writing/gu)).toHaveLength(1);
    expect(offers()).toEqual([`Open`, `More`, `Open`]);
    writing.value = new Set();
    await nextTick();
    expect(element.textContent).not.toContain(`Writing`);
    expect(forgotten.mock.calls.map(([, path]) => path)).toEqual([SITE[1]!.path]);
    // The turn's end may have brought a stylesheet for either.
    writing.value = undefined;
    await nextTick();
    expect(forgotten).toHaveBeenCalledTimes(3);
});

it(`folds the project's own pages to one line, and a press lists them there`, async () => {
    const shells: ChatDeliverable[] = [`web/index.html`, `docs/index.html`].map((path) => ({ path, kind: `html`, turnId: 1 }));
    const { element, buttons, offers } = draw([...shells, PDF], OWNER);
    expect(offers().filter((offer) => offer === `Open`)).toHaveLength(1);
    expect(element.textContent).toContain(`2 HTML files changed`);
    buttons()
        .find((button) => button.textContent?.trim() === `Show`)!
        .click();
    await nextTick();
    expect(offers().filter((offer) => offer === `Open`)).toHaveLength(3);
});
