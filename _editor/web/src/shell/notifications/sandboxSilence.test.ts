// A sandbox the platform gave up on: one card a message, none for the open one, and the desktop app told while its reader is
// elsewhere, with its return.
import "@intentic/testing/dom";
import type { SandboxSilence, SandboxSummary } from "@intentic/api-contract";
import { effectScope, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { useNotifications } from "../../workbench/notifications/notifications";

const sandboxes = ref<SandboxSummary[]>([]);
const activeSandboxId = ref<string | undefined>(`open`);
const refresh = jest.fn(async () => sandboxes.value);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, activeSandboxId, refresh }) }));
const readerHere = ref(false);
jest.doMock(`../../workbench/browser-tab/readerHere`, () => ({ readerHere }));
const posted = jest.fn();
const withdrawn = jest.fn();
let inApp = true;
jest.doMock(`../../app/environments/desktopNotices`, () => ({ desktopNotices: () => inApp, postDesktopNotice: posted, withdrawDesktopNotice: withdrawn }));
const silenceNotice = jest.fn(async (_input: { tag: string }) => ({ title: `Shop is back`, body: `It was away for 12 minutes.`, url: `/s/shop/settings`, quiet: true }));
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { sandbox: { silenceNotice } } }));

const { holdSandboxSilence, silencesOf, silenceShown } = await import("./sandboxSilence");

const silence = (tag: string, title = `"Shop" cannot be reached`): SandboxSilence => ({
    since: `2026-12-31T10:00:00.000Z`,
    toldAt: `2026-12-31T10:05:00.000Z`,
    tag,
    title,
    body: `Nothing has reached it for 5 minutes.`,
});
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
const scope = effectScope();
const settle = async (): Promise<void> => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve));
};
const card = () => useNotifications().notifications.value.find((item) => item.id === `sandbox-silence`);

beforeAll(() => {
    scope.run(() => holdSandboxSilence(router));
});
afterAll(() => scope.stop());
afterEach(async () => {
    sandboxes.value = [];
    readerHere.value = false;
    await settle();
    jest.clearAllMocks();
});

test(`the sandboxes lost with one computer are one message`, () => {
    const rows = [
        sandboxSummary({ id: `a`, silence: silence(`silence-1`) }),
        sandboxSummary({ id: `b`, silence: silence(`silence-1`) }),
        sandboxSummary({ id: `c`, silence: null }),
        sandboxSummary({ id: `d` }),
    ];
    expect(silencesOf(rows).map(({ tag, sandboxes: ids }) => [tag, ids])).toEqual([[`silence-1`, [`a`, `b`]]]);
});

test(`the open sandbox has a card of its own, and one put away stays away`, () => {
    const silences = silencesOf([sandboxSummary({ id: `open`, silence: silence(`silence-1`) }), sandboxSummary({ id: `shop`, silence: silence(`silence-2`) })]);
    expect(silenceShown(silences, `open`, new Set())?.tag).toBe(`silence-2`);
    expect(silenceShown(silences, `open`, new Set([`silence-2`]))).toBeUndefined();
});

test(`the card says the message, opens the sandbox's page and goes with the silence`, async () => {
    readerHere.value = true;
    sandboxes.value = [sandboxSummary({ id: `shop`, name: `Shop`, silence: silence(`silence-3`) })];
    await settle();
    expect(card()?.title).toBe(`"Shop" cannot be reached`);
    await card()?.actions?.[0]?.run();
    expect(router.currentRoute.value.path).toBe(`/s/shop/settings`);
    expect(posted).not.toHaveBeenCalled();
    sandboxes.value = [sandboxSummary({ id: `shop`, name: `Shop`, silence: null })];
    await settle();
    expect(card()).toBeUndefined();
    expect(posted).not.toHaveBeenCalled();
    expect(withdrawn).not.toHaveBeenCalled();
});

test(`a reader who is elsewhere is told by the desktop app once, and once more when it is back`, async () => {
    sandboxes.value = [sandboxSummary({ id: `shop`, name: `Shop`, silence: silence(`silence-4`) })];
    await settle();
    // The list read again says the same.
    sandboxes.value = [sandboxSummary({ id: `shop`, name: `Shop`, silence: silence(`silence-4`) })];
    await settle();
    expect(posted).toHaveBeenCalledTimes(1);
    expect(posted).toHaveBeenLastCalledWith(expect.objectContaining({ key: `silence-4`, kind: `asks`, title: `"Shop" cannot be reached`, silent: false }));
    sandboxes.value = [sandboxSummary({ id: `shop`, name: `Shop`, silence: null })];
    await settle();
    expect(silenceNotice).toHaveBeenCalledWith({ tag: `silence-4` });
    expect(posted).toHaveBeenCalledTimes(2);
    expect(posted).toHaveBeenLastCalledWith(expect.objectContaining({ key: `silence-4`, title: `Shop is back`, silent: true }));
});

test(`what stood there goes when nobody can say how long it was away, or the reader is back`, async () => {
    silenceNotice.mockImplementationOnce(async () => {
        throw new Error(`gone`);
    });
    sandboxes.value = [sandboxSummary({ id: `shop`, name: `Shop`, silence: silence(`silence-5`) })];
    await settle();
    sandboxes.value = [];
    await settle();
    expect(posted).toHaveBeenCalledTimes(1);
    expect(withdrawn).toHaveBeenCalledWith(`silence-5`);
});
