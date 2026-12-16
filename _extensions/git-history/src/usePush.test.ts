import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { fakeSessionApi } from "@intentic/extension-api/session-testing";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createApp, effectScope, ref } from "vue";
import { bindHost } from "./host.js";
import { messages } from "./i18n.js";
import { manifest } from "./manifest.js";
import { pushOf, startPush, usePush } from "./usePush.js";

// A push from the history tab runs the repository's pre-push hook, minutes of it, and the tab is closed and reopened at
// will meanwhile. These hold that the push and its refusal are not the tab's to lose: a reopened tab shows it running,
// offers no second one, and says the refusal that landed while it was closed, once, after a receipt said it first.

await registerExtensionMessages(extensionIdOf(manifest), messages);

type Git = IntenticApi[`sandbox`][`rpc`][`git`];

const pushRun = (over: Partial<PushRun> = {}): PushRun => ({ status: `idle`, repo: `root`, command: `git push`, output: ``, ...over });

// The daemon's two push routes for one repository: a start that answers when the test lets it, and a state read of
// whatever the test last set. The host's operations ledger is the session fake's.
const fakeDaemon = () => {
    const session = fakeSessionApi();
    const started = Promise.withResolvers<{ ok: true }>();
    const state = { now: pushRun() };
    const push = jest.fn(() => started.promise);
    const pushState = jest.fn(() => Promise.resolve(state.now));
    bindHost(
        unstubbed<IntenticApi>(`host`, {
            ...session.api,
            sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, {
                rpc: unstubbed<IntenticApi[`sandbox`][`rpc`]>(`rpc`, { git: unstubbed<Git>(`git`, { push, pushState }) }),
                readKey: (procedure, input) => [procedure, input, `sandbox`],
                key: (...parts) => [...parts, `sandbox`],
            }),
        }),
    );
    return { state, push, pushState, receipts: session.receipts, start: () => started.resolve({ ok: true }) };
};

// One history tab on `repo`, as it sets up; `close` is the tab going.
const openTab = (repo: string) => {
    const app = createApp({});
    const client = new QueryClient();
    app.use(VueQueryPlugin, { queryClient: client });
    const scope = effectScope();
    const tab = app.runWithContext(() => scope.run(() => usePush(ref(repo))))!;
    return {
        ...tab,
        close: (): void => {
            scope.stop();
            client.clear();
        },
    };
};

beforeEach(() => resetSandboxScope());

test(`a refusal that lands after the tab closed waits for the next tab, which says it once`, async () => {
    const daemon = fakeDaemon();
    const tab = openTab(`root`);
    const pushing = tab.push(`feature`);
    expect(tab.running.value).toBe(true);
    tab.close();

    daemon.state.now = pushRun({ status: `failed`, reason: `pre-push hook exited 1`, refusedBy: `hook` });
    daemon.start();
    await pushing;
    expect(pushOf(`root`)).toEqual({ branch: `feature`, running: false, refusal: `Push was refused: pre-push hook exited 1` });
    expect(daemon.receipts).toEqual([{ tone: `problem`, title: `Push was refused: pre-push hook exited 1` }]);

    const reopened = openTab(`root`);
    expect(reopened.running.value).toBe(false);
    expect(reopened.refusal.value).toBe(`Push was refused: pre-push hook exited 1`);
    reopened.close();

    const later = openTab(`root`);
    expect(later.refusal.value).toBeUndefined();
    later.close();
});

test(`a tab reopened while its push runs shows it running and sends no second one`, async () => {
    const daemon = fakeDaemon();
    const pushing = startPush(`root`, `feature`);

    const reopened = openTab(`root`);
    expect(reopened.running.value).toBe(true);
    expect(reopened.branch.value).toBe(`feature`);
    await reopened.push(`other`);
    expect(daemon.push).toHaveBeenCalledTimes(1);

    daemon.state.now = pushRun({ status: `passed` });
    daemon.start();
    await pushing;
    expect(reopened.running.value).toBe(false);
    expect(reopened.refusal.value).toBeUndefined();
    expect(daemon.receipts).toEqual([]);
    reopened.close();
});

test(`a push that goes with no tab open says so in a receipt, and no tab says anything after`, async () => {
    const daemon = fakeDaemon();
    const pushing = startPush(`root`, `feature`);
    daemon.state.now = pushRun({ status: `passed` });
    daemon.start();
    await pushing;
    expect(daemon.receipts).toEqual([{ tone: `done`, title: `Pushed feature` }]);
    expect(pushOf(`root`)).toBeUndefined();

    const tab = openTab(`root`);
    expect(tab.running.value).toBe(false);
    expect(tab.refusal.value).toBeUndefined();
    tab.close();
});

// After a reload nothing in the window remembers the press; the daemon still has the run.
test(`a tab opened on a push the daemon says is running follows it to its verdict`, async () => {
    const daemon = fakeDaemon();
    daemon.state.now = pushRun({ status: `running` });

    const tab = openTab(`root`);
    await waitFor(() => expect(tab.running.value).toBe(true));
    expect(tab.branch.value).toBeUndefined();

    daemon.state.now = pushRun({ status: `failed`, reason: `remote rejected`, refusedBy: `remote` });
    await waitFor(() => expect(tab.refusal.value).toBe(`Push was refused: remote rejected`), { timeout: 3_000 });
    expect(tab.running.value).toBe(false);
    expect(daemon.push).not.toHaveBeenCalled();
    tab.close();
});

test(`a push still going when the sandbox is switched is not followed into the next one`, async () => {
    const daemon = fakeDaemon();
    const pushing = startPush(`root`, `feature`);
    resetSandboxScope();

    daemon.state.now = pushRun({ status: `failed`, reason: `not ours` });
    daemon.start();
    await pushing;
    expect(daemon.pushState).not.toHaveBeenCalled();
    expect(pushOf(`root`)).toBeUndefined();
    expect(daemon.receipts).toEqual([]);
});
