import "@intentic/testing/dom";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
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
const { default: ChatTurnDeliverables } = await import(`./ChatTurnDeliverables.vue`);
const { settleShareLink, shareLinkAsk } = await import(`../../../../models/share-links/shareLinkAsk`);

const opened = jest.fn<(path: string, line?: number) => void>();
const PUBLISHED: ChatSurface = { imageUrl: () => undefined };
const OWNER: ChatSurface = { ...PUBLISHED, openFile: opened, resultConversation: () => `c1`, resultBox: () => `box` };
const GUEST: ChatSurface = { ...OWNER, resultsInPlace: () => true };

const mount = mounting();
const PDF: ChatDeliverable = { path: `board/minutes.pdf`, kind: `pdf`, turnId: 1 };
const draw = (deliverables: readonly ChatDeliverable[], surface: ChatSurface) => {
    const element = mount(ChatTurnDeliverables, { deliverables }, { provides: [provided(CHAT_SURFACE, surface)], plugins: [(app) => app.use(PrimeVue)] });
    const buttons = (): HTMLButtonElement[] => [...element.querySelectorAll(`button`)];
    // What the presses on it do, in order, by the first word of each.
    const offers = (): (string | undefined)[] => buttons().filter((button) => !button.disabled).map((button) => button.getAttribute(`aria-label`)?.split(` `)[0]);
    const press = async (offer: string): Promise<HTMLButtonElement> => {
        const button = buttons().find((candidate) => candidate.getAttribute(`aria-label`)?.startsWith(offer))!;
        button.click();
        await nextTick();
        return button;
    };
    return { element, buttons, offers, press };
};

afterEach(() => {
    for (const calls of [opened, read, saved]) {
        calls.mockClear();
    }
    settleShareLink();
    setHtmlPreviewed(`site/index.html`, false);
});

it(`opens a document in the viewer by its path, a web page rendered rather than as its source`, async () => {
    await draw([PDF], OWNER).press(`Open`);
    await draw([{ path: `site/index.html`, kind: `html`, turnId: 1 }], OWNER).press(`Open`);
    expect(opened.mock.calls).toEqual([[PDF.path], [`site/index.html`]]);
    expect([htmlPreviewed(PDF.path), htmlPreviewed(`site/index.html`)]).toEqual([false, true]);
});

it(`downloads it from the conversation and box it is in, and shares it from the shell's panel hung off its own press`, async () => {
    const { offers, press } = draw([PDF], OWNER);
    expect(offers()).toEqual([`Open`, `Share`, `Download`, `Print`]);
    await press(`Download`);
    expect(saved.mock.calls).toEqual([[`c1`, PDF.path, `box`]]);
    const share = await press(`Share`);
    expect(shareLinkAsk.value).toMatchObject({ target: { source: { kind: `file`, path: PDF.path } } });
    expect(shareLinkAsk.value?.anchor).toBe(share);
});

it(`says a download that failed`, async () => {
    saved.mockRejectedValueOnce(new Error(`gone`));
    const { element, press } = draw([PDF], OWNER);
    await press(`Download`);
    await nextTick();
    expect(element.querySelector(`[role="alert"]`)).not.toBeNull();
});

// A guest has the conversation and no workspace to open or share from.
it(`gives a guest the document over the chat, and no share`, async () => {
    const { offers, press } = draw([PDF], GUEST);
    expect(offers()).toEqual([`Open`, `Download`, `Print`]);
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
