// A failed read shows the daemon's message, or the version drift when this app's schema refused the answer; what a view
// has of a read (`loaded`) is a wait while the read is held and nothing at all while the view has not asked for it.
import { waitFor } from "@intentic/testing/bun";
import { effectScope, type EffectScope } from "vue";
import { z } from "zod";
import { queryClient } from "../../../lib/queryPersistence";
import { SandboxHttpError, wordsOf } from "../sandboxHttpError";
import { sandboxIs } from "../../../testing/sandboxAnswering";
import { loadContract } from "../daemon/contract";
import { setDaemonBoot } from "../useDaemonBoot";
import { useSandboxQuery } from "../useSandboxQuery";

let scope: EffectScope | undefined;
const failingRead = (key: string, fail: () => unknown) => {
    scope = effectScope();
    return scope.run(() => useSandboxQuery({ queryKey: [key], queryFn: async () => fail(), retry: false }, `sbx-1`))!;
};

afterEach(() => {
    scope?.stop();
    scope = undefined;
    queryClient.clear();
    sandboxIs(`idle`);
    setDaemonBoot(undefined);
});

// The failure seen on a sandbox one release apart from the page: an extension kind this app's schema no longer lists.
const EXTENSION_KINDS = z.object({ kind: z.enum([`cli`, `browser`, `device`, `webext`, `agent`]) });

describe(`useSandboxQuery`, () => {
    it(`names the version drift when this app's schema refuses the daemon's answer`, async () => {
        const { error } = failingRead(`extensions`, () => EXTENSION_KINDS.parse({ kind: `service` }));
        await waitFor(() => expect(error.value).toEqual(expect.any(String)));
        expect(error.value).toStartWith(`This sandbox answered in a shape this app doesn't expect.`);
        expect(error.value).not.toContain(`invalid_value`);
    });

    // A read the person's access refuses was never theirs to load: no failure to draw, no wait, nothing held from before.
    it(`says a read the person's access refuses is locked, with why, and draws it as not asked for`, async () => {
        const { error, loaded, locked } = failingRead(`capabilities`, () => {
            throw new SandboxHttpError(403, `maintainer access required`, wordsOf({ error: `maintainer access required`, floor: `maintainer`, reason: `floor` }));
        });
        await waitFor(() => expect(locked.value).toEqual({ kind: `tier`, floor: `maintainer` }));
        expect(error.value).toBeUndefined();
        expect(loaded.value).toEqual({ state: `idle` });
    });

    // A try the read makes by itself after failing (a push, an interval) clears vue-query's own error while it runs; views
    // that say the failure from `error`, with nothing in <Await>'s failed slot, drew a blank for the whole retry cycle,
    // under a `loaded` that still said failed (the agent review's diff is invalidated about once a second while files land).
    it(`keeps saying the failure through a retry the read makes by itself, as loaded does`, async () => {
        let tries = 0;
        const { query, error, loaded } = failingRead(`changes`, async () => {
            tries += 1;
            if (tries === 1) {
                throw new Error(`The sandbox is restarting.`);
            }
            return await new Promise(() => {});
        });
        await waitFor(() => expect(loaded.value.state).toBe(`failed`));
        void queryClient.invalidateQueries({ queryKey: [`changes`] });
        await waitFor(() => expect(query.isFetching.value).toBe(true));
        expect(loaded.value.state).toBe(`failed`);
        expect(error.value).toBe(`The sandbox is restarting.`);
    });

    // kind-lynx-0knq (10-15): a read held while the sandbox woke had `isLoading` false, and the workspace said it was
    // empty for half a minute. Held is a wait.
    it(`says a read held while the sandbox does not answer is a wait, never an empty answer`, () => {
        scope = effectScope();
        const { query, loaded } = scope.run(() => useSandboxQuery({ queryKey: [`tree`], queryFn: async () => [`main.ts`] }))!;
        expect(query.isFetching.value).toBe(false);
        expect(loaded.value.state).toBe(`waiting`);
    });

    // A step of the boot that hangs holds what needs it, not the file tree beside it.
    it(`asks a sandbox still starting for what is open, and holds the rest`, async () => {
        await loadContract();
        sandboxIs(`online`);
        setDaemonBoot({ ready: false, startedAt: 0, steps: [], areas: { files: `open`, agents: `opening` } });
        scope = effectScope();
        const read = (key: unknown[]) => scope!.run(() => useSandboxQuery({ queryKey: key, queryFn: async () => [`main.ts`] }))!;
        const [tree, copy, agents, unnamed] = [
            read([`workspace.tree`, {}, `s1`]),
            // One conversation's copy of the files is there once the conversations are.
            read([`workspace.tree`, { agent: `a1` }, `s1`]),
            read([`agents.list`, `s1`]),
            read([`git.changes`, `s1`]),
        ];
        await waitFor(() => expect(tree.loaded.value).toMatchObject({ state: `ready`, data: [`main.ts`] }));
        expect([copy, agents, unnamed].map(({ query }) => query.fetchStatus.value)).toEqual([`idle`, `idle`, `idle`]);

        setDaemonBoot({ ready: false, startedAt: 0, steps: [], areas: { files: `open`, agents: `open`, extensions: `opening` } });
        await waitFor(() => expect([copy, agents].map(({ query }) => query.data.value)).toEqual([[`main.ts`], [`main.ts`]]));
        expect(unnamed.query.fetchStatus.value).toBe(`idle`);
    });
});
