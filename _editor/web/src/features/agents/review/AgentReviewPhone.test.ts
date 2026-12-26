import "@intentic/testing/dom";
import type { AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, createApp, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";
import * as actualUi from "@intentic/ui";

// The review on a phone, where the list and the open file take turns on the whole screen.

// The page is the Android app's from the first read of the flags on, so the tab says so before anything is loaded.
for (const [key, value] of [[``, `native`], [`.back`, `app`], [`.bar`, `1`]] as const) {
    sessionStorage.setItem(`intentic.embed${key}`, value);
}
globalThis.Element.prototype.scrollIntoView ??= (): void => {};
const realUi = { ...actualUi };
jest.doMock("@intentic/ui", () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), mobile: ref(true) }) }));
jest.doMock("../../workspace/viewers/DiffView.vue", () => ({ default: { render: () => null } }));
jest.doMock("../../workspace/viewers/BinaryDiffView.vue", () => ({ default: { render: () => null } }));
// Loaded ahead of the viewer above, and as little wanted here.
jest.doMock("../../workspace/files/useMonaco", () => ({ useMonaco: () => ({ warmEditor: () => undefined }) }));
const { default: AgentReviewPanel } = await import("./AgentReviewPanel.vue");
const { useAgentChanges } = await import("./useAgentChanges");
const { router } = await import("../../../router");
const { installNativeBar } = await import("../../../app/environments/nativeBar");

const AGENT = `a1`;
const file = (path: string) => ({ path, status: `modified` as const, additions: 10, deletions: 1, landed: false });
const changes: AgentChanges = {
    absorbed: 0,
    repos: [{ repo: `root`, branch: `agent/a1`, changes: [file(`a.ts`), file(`b.ts`), file(`c.ts`)], modules: [] }],
};

let app: App | undefined;
const reading: boolean[] = [];
const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(() => void nextTick(resolve), ms));

const mount = async (): Promise<HTMLElement> => {
    queryClient.setQueryData(rpcKey(`agents.diff`, { id: AGENT }), changes);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        setup() {
            const review = useAgentChanges(ref(AGENT));
            return () =>
                h(AgentReviewPanel, {
                    agentId: AGENT,
                    changes: review,
                    streaming: false,
                    writing: false,
                    "onUpdate:reading": (on: boolean) => reading.push(on),
                });
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await settle();
    return el;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    reading.length = 0;
    queryClient.clear();
});

const press = async (el: HTMLElement, match: (button: HTMLButtonElement) => boolean): Promise<void> => {
    [...el.querySelectorAll(`button`)].find(match)!.click();
    await settle();
};
const row = (name: string) => (button: HTMLButtonElement) =>
    button.closest(`[class*="group/file"]`) !== null && button.textContent?.includes(name) === true;
const named = (name: string) => (button: HTMLButtonElement) => button.getAttribute(`aria-label`) === name || button.textContent?.trim() === name;
const openFile = (el: HTMLElement): string | undefined => el.querySelector(`section`)?.textContent?.match(/[abc]\.ts/)?.[0];
const listShown = (el: HTMLElement): boolean => el.querySelector<HTMLElement>(`aside`)?.style.display !== `none`;

// It left the review for whatever stood behind it, and the reader's place in the list with it.
it(`back from an open file is back to the list it was opened from`, async () => {
    const el = await mount();
    expect(openFile(el)).toBeUndefined();
    await press(el, row(`b.ts`));
    expect([openFile(el), listShown(el)]).toEqual([`b.ts`, false]);
    const depth = history.length;
    await press(el, named(`Next file`));
    expect([openFile(el), history.length]).toEqual([`c.ts`, depth]);
    history.back();
    await settle(20);
    expect([openFile(el), listShown(el)]).toEqual([undefined, true]);
    expect(reading).toEqual([true, false]);
});

// Its bar, arrow included, is the screen's: the app's own stood over it with a second arrow until 2026-12-26.
it(`takes the Android app's bar down over an open file, and puts it back over the list`, async () => {
    const own: boolean[] = [];
    window.intenticNative = { head: (_title, whole) => void own.push(whole) };
    installNativeBar();
    const el = await mount();
    await press(el, row(`b.ts`));
    expect(own.at(-1)).toBe(true);
    await press(el, named(`Back to the file list`));
    expect(own.at(-1)).toBe(false);
    delete window.intenticNative;
});
