// When a page is settled: not while its code, a view's first answer or a busy mark is on its way, and with those named
// when they are the state being shown.
import "@intentic/testing/dom";
import { loadChunk } from "@intentic/ui";
import { QueryObserver } from "@tanstack/vue-query";
import { createMemoryHistory, createRouter } from "vue-router";
import { queryClient } from "../lib/queryPersistence";
import { installNavigation } from "../workbench/navigation/navigation";
import { pageSettled, watchPage, wearLook } from "./agentPage";

const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)`, component: { render: () => null } }] });

beforeAll(async () => {
    // jsdom has none of these, and draws nothing: no fonts to wait for, no animation, words as they are in the markup and
    // a box for every element.
    Object.defineProperty(HTMLElement.prototype, `innerText`, {
        configurable: true,
        get(this: HTMLElement) {
            return this.textContent;
        },
    });
    Object.defineProperty(document, `fonts`, { configurable: true, value: { status: `loaded` } });
    Object.defineProperty(document, `getAnimations`, { configurable: true, value: () => [] });
    Object.defineProperty(Element.prototype, `getClientRects`, { configurable: true, value: () => [new DOMRect(0, 0, 10, 10)] });
    installNavigation(router);
    await router.push(`/`);
    watchPage();
});
afterEach(() => {
    document.body.replaceChildren();
    queryClient.clear();
});

const after = (ms: number, run: () => void): void => void setTimeout(run, ms);

it("settles once nothing is waited for and nothing changes", async () => {
    after(100, () => document.body.append(`late`));
    const { settled, ms, waitingOn } = await pageSettled();
    expect({ settled, waitingOn }).toEqual({ settled: true, waitingOn: [] });
    expect(ms).toBeGreaterThanOrEqual(200);
});

it("waits out lazy code and a busy mark, however little moves meanwhile", async () => {
    document.body.innerHTML = `<div role="status" aria-busy="true">Reading roles</div>`;
    const done: string[] = [];
    void loadChunk(async () => {
        await new Promise<void>((arrive) => after(400, arrive));
        done.push(`code`);
        after(200, () => {
            done.push(`drawn`);
            document.body.replaceChildren(`Roles`);
        });
    });
    const { settled } = await pageSettled();
    expect(settled).toBe(true);
    expect(done).toEqual([`code`, `drawn`]);
});

it("names what it was still waiting for when it stops waiting", async () => {
    document.body.innerHTML = `<div role="status" aria-busy="true">Reading roles</div>`;
    const observer = new QueryObserver(queryClient, { queryKey: [`roles.list`], queryFn: () => new Promise(() => undefined) });
    const stop = observer.subscribe(() => undefined);
    expect(await pageSettled(300)).toMatchObject({
        settled: false,
        waitingOn: [`busy: status "Reading roles"`, `the first answer to ["roles.list"]`],
    });
    stop();
});

it("a navigation still going is waited for", async () => {
    const release: { go: () => void } = { go: () => undefined };
    const remove = router.beforeResolve(() => new Promise<void>((resolve) => (release.go = resolve)));
    void router.push(`/next`);
    expect(await pageSettled(300)).toMatchObject({ settled: false, waitingOn: [`a navigation`] });
    release.go();
    remove();
    expect((await pageSettled()).settled).toBe(true);
});

it("sets the same named looks as Appearance and reads the settled result", async () => {
    expect(await wearLook(`dark`)).toMatchObject({ look: `dark`, mode: `dark`, skin: `sanctum`, waitingOn: [] });
    expect(await wearLook(`sunset`)).toMatchObject({ look: `sunset`, mode: `dark`, skin: `sanctum-sunset`, waitingOn: [] });
    expect((await wearLook()).look).toBe(`sunset`);
});
