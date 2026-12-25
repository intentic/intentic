import { stubGlobal } from "@intentic/testing/bun";
import { effectScope } from "vue";

// The kit's device composable reads the media queries as it loads, which the test DOM does not have.
stubGlobal(`matchMedia`, (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
const { useViewerLoad } = await import("./useViewerLoad");

const mount = (failed?: (message: string) => void) => {
    const scope = effectScope();
    const load = scope.run(() => useViewerLoad(() => `Could not read this file.`, failed === undefined ? {} : { failed }))!;
    return { load, scope };
};

describe(`useViewerLoad`, () => {
    it(`drops a slow load for the previous file that finishes after the current one`, async () => {
        const { load } = mount();
        const shown: string[] = [];
        const slow = Promise.withResolvers<string>();
        const fast = Promise.withResolvers<string>();
        const show = (pending: Promise<string>) =>
            load.start(async (isLatest) => {
                const text = await pending;
                if (isLatest()) {
                    shown.push(text);
                }
            });

        const first = show(slow.promise);
        const second = show(fast.promise);
        fast.resolve(`current file`);
        await second;
        expect(load.loading.value).toBe(false);

        // The earlier load answering late neither draws, nor turns the spinner back on, nor reports an error.
        slow.resolve(`previous file`);
        await first;
        expect(shown).toEqual([`current file`]);
        expect(load.loading.value).toBe(false);
        expect(load.error.value).toBeUndefined();
    });

    it(`keeps a stale load's failure off the pane`, async () => {
        const { load } = mount();
        const slow = Promise.withResolvers<void>();
        const first = load.start(() => slow.promise);
        const current = Promise.withResolvers<void>();
        const second = load.start(() => current.promise);

        slow.reject(new Error(`the previous file was corrupt`));
        await first;
        expect(load.error.value).toBeUndefined();
        expect(load.loading.value).toBe(true);

        current.resolve();
        await second;
        expect(load.loading.value).toBe(false);
    });

    it(`says what failed in the error's own words, reports it to whoever asked, and clears it when the next load starts`, async () => {
        const reported: string[] = [];
        const { load } = mount((message) => reported.push(message));
        await load.start(async () => {
            throw new Error(`Sheet "Data" does not exist.`);
        });
        expect(load.error.value).toBe(`Sheet "Data" does not exist.`);
        expect(load.loading.value).toBe(false);
        expect(load.stale.value).toBe(false);
        expect(reported).toEqual([`Sheet "Data" does not exist.`]);
        const next = Promise.withResolvers<void>();
        const running = load.start(() => next.promise);
        expect(load.error.value).toBeUndefined();
        expect(load.loading.value).toBe(true);
        next.resolve();
        await running;
        expect(load.loading.value).toBe(false);
    });

    /* A refresh: the file changed on disk while open, which is how an agent's live edits reach a reader. */
    it(`keeps the last rendering when a refresh fails, says it is stale, and clears that once one draws`, async () => {
        const reported: string[] = [];
        const { load } = mount((message) => reported.push(message));
        await load.start(async () => {});
        await load.start(async () => {
            throw new Error(`end of central directory not found`);
        });
        expect(load.error.value).toBeUndefined();
        expect(load.stale.value).toBe(true);
        expect(reported).toEqual([]);

        await load.start(async () => {});
        expect(load.stale.value).toBe(false);
    });

    it(`drops a load still running when the viewer closes`, async () => {
        const { load, scope } = mount();
        const file = Promise.withResolvers<void>();
        const running = load.start(() => file.promise);
        scope.stop();
        file.reject(new Error(`too late`));
        await running;
        expect(load.error.value).toBeUndefined();
        expect(load.loading.value).toBe(true);
    });
});
