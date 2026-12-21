import type { SandboxSummary } from "@intentic/api-contract";
import { type Ref, ref } from "vue";
import type { DesktopPresence } from "../../app/environments/presence/desktopPresence";
import { LINK_HOST } from "../../app/environments/localHost";
import { SANDBOX_LIST_KEY } from "../../client/sandbox/useSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { inSetup } from "../../testing/inSetup";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { useSandboxPresence } from "./useSandboxPresence";

// THIS COMPUTER'S WINDOW, which reads no sandbox: the workspace's word where it said one, the platform's list where it
// did not. The workspace's own readings are useHomeAttention.test.ts's.

const LISTED: SandboxSummary[] = [
    sandboxSummary({ id: `up`, lastSeenAt: `2026-12-21T08:00:00Z` }),
    sandboxSummary({ id: `down`, lastSeenAt: `2026-12-21T08:00:00Z`, sleep: { heardAt: `2026-12-21T09:00:00Z`, wakeable: true } }),
];

let stop = (): void => undefined;
const inLocalWindow = (presence?: Ref<readonly DesktopPresence[]>) => {
    window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:1`, token: `t`, id: `f`, name: `f`, path: `/f` };
    window.__INTENTIC_LOCAL_HOST__ = presence === undefined ? LINK_HOST : { ...LINK_HOST, presence };
    queryClient.setQueryData(SANDBOX_LIST_KEY, LISTED);
    const mounted = inSetup(() => useSandboxPresence());
    stop = mounted.stop;
    return mounted.result;
};

afterEach(() => {
    stop();
    queryClient.clear();
    delete window.__INTENTIC_LOCAL__;
    delete window.__INTENTIC_LOCAL_HOST__;
});

it(`draws what the workspace told the app, and follows it as it changes`, () => {
    const told = ref<readonly DesktopPresence[]>([{ id: `up`, presence: `working`, needsYou: 2, working: 1 }]);
    const presence = inLocalWindow(told);

    expect(presence.value.get(`up`)).toEqual({ id: `up`, presence: `working`, needsYou: 2, working: 1 });

    told.value = [{ id: `up`, presence: `asleep` }];

    expect(presence.value.get(`up`)).toEqual({ id: `up`, presence: `asleep` });
});

it(`goes by the platform's list for a sandbox the workspace has not read, and in an app that carries no word of it`, () => {
    // Not in the told list, or told as not known yet.
    const presence = inLocalWindow(ref<readonly DesktopPresence[]>([{ id: `down`, presence: `unknown` }]));
    const words = () => [...presence.value.values()].map((box) => [box.id, box.presence]);
    expect(words()).toEqual([[`up`, `unknown`], [`down`, `asleep`]]);
    stop();

    const bare = inLocalWindow();
    expect([...bare.value.values()].map((box) => [box.id, box.presence])).toEqual([[`up`, `unknown`], [`down`, `asleep`]]);
});
