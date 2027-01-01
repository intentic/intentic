import type { ApprovalsList, ApprovalSummary, HookRequest, HookRequests, PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { AskSource, IntenticApi } from "@intentic/extension-api";
import { QueryClient, useQuery } from "@tanstack/vue-query";
import { waitFor } from "@intentic/testing/bun";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { activate } from "./extension";
import { messages } from "./i18n";
import { manifest } from "./manifest";
import { waitingHooksOf } from "./useHookRequests";

// What the extension hands the host: the queue's asks and answered rows off reads that stand, and who sees which.

// The host registers this before it calls `activate`; a test that calls `activate` itself has to, or every label it
// asserts on reads as its own dotted key.
await registerExtensionMessages(extensionIdOf(manifest), messages);

const post = (id: string, over: Partial<PostApprovalSummary> = {}): PostApprovalSummary => ({
    id,
    kind: `post`,
    platform: `x`,
    content: `hi`,
    status: `proposed`,
    ...over,
});

const hookSet = (digest: string, over: Partial<HookRequest> = {}): HookRequest => ({
    digest,
    seenAt: 1,
    hooks: [{ source: `project`, event: `PreToolUse`, matcher: `Bash`, type: `command`, run: `./guard.sh` }],
    scripts: [],
    ...over,
});

const subscriptions: { dispose(): void }[] = [];
const client = new QueryClient();
afterEach(() => {
    for (const subscription of subscriptions.splice(0)) {
        subscription.dispose();
    }
    client.clear();
});

const refused = (): never => {
    throw new Error(`requires the maintainer tier`);
};

// The host's own read over vue-query, without its gate on a sandbox that answers. `hooks` absent is a reader below
// maintainer, whom the daemon refuses both reads floored there.
const activateWith = (queue: () => ApprovalsList, hooks?: () => HookRequests, unreadable: readonly string[] = []): { readonly source: AskSource; readonly floored: ReturnType<typeof jest.fn> } => {
    const sources: AskSource[] = [];
    const floored = jest.fn();
    const whose = <T>(read: () => T): T => {
        floored();
        return hooks === undefined ? refused() : read();
    };
    const api = {
        asks: {
            register: (source: AskSource) => {
                sources.push(source);
                return { dispose: () => undefined };
            },
        },
        sandbox: {
            readKey: (procedure: string) => [procedure, `box`],
            role: () => (hooks === undefined ? `viewer` : `owner`),
            rpc: {
                approvals: { list: async () => queue(), hookRequests: async () => whose(() => hooks?.()) },
                automations: { pendingList: async () => whose(() => ({ approvals: [], unreadable })) },
            },
            query: (spec: Parameters<typeof useQuery>[0]) => ({ query: useQuery({ ...spec, retry: false } as Parameters<typeof useQuery>[0], client) }),
        },
    } as unknown as IntenticApi;
    activate(api, { extensionId: `ext-approvals`, subscriptions });
    return { source: sources[0]!, floored };
};
const ids = (rows: readonly { readonly id: string }[] | undefined): string[] | undefined => rows?.map(({ id }) => id);
// The daemon's push for the queue, as the host hears it (its queryKeys.ts `approvals`): every read of it is asked again.
const pushed = (): Promise<void> => client.invalidateQueries();

it(`hands the board what waits, what is ahead and what was done, each opened by its own card and no page of its own`, async () => {
    const queue = { approvals: [post(`a`), post(`b`, { status: `done` }), post(`c`, { status: `approved`, scheduledAt: Date.now() + 3_600_000 })], invalid: [] };
    const { source } = activateWith(() => queue, () => ({ requests: [hookSet(`h`), hookSet(`k`, { dismissed: true })] }), [`nightly.json`]);
    await waitFor(() => expect(ids(source.asks())).toEqual([`a`, `unreadable`, `hooks:h`]));
    expect(ids(source.ahead?.())).toEqual([`c`]);
    expect(ids(source.settled?.())).toEqual([`b`, `hooks:k`]);
    expect([source.view, source.open, typeof source.card]).toEqual([undefined, undefined, `function`]);
    expect(manifest.contributes?.views).toBeUndefined();
});

it(`asks nothing of a reader below maintainer, whose presses the daemon refuses, and still shows what was answered`, async () => {
    const { source, floored } = activateWith(() => ({ approvals: [post(`a`), post(`b`, { status: `done` })], invalid: [] }));
    await waitFor(() => expect(ids(source.settled?.())).toEqual([`b`]));
    expect(source.asks()).toEqual([]);
    expect(floored).not.toHaveBeenCalled();
});

// An agent through with a failure writes none of the queue's files: the daemon only says the queue moved.
it(`brings a failure's card back with the push that says its agent is through`, async () => {
    const failed: ApprovalSummary = { id: `rel`, kind: `action`, summary: `Release`, instructions: `Release it.`, status: `failed` };
    let ongoing = true;
    const { source } = activateWith(
        () => ({ approvals: [failed], invalid: [], fixes: { rel: { conversationId: `approval-fix-1`, ongoing, stance: ongoing ? `working` : `landed`, label: `Working`, hint: `` } } }),
        () => ({ requests: [] }),
    );
    await waitFor(() => expect(ids(source.ahead?.())).toEqual([`rel`]));
    expect(source.asks()).toEqual([]);
    ongoing = false;
    await pushed();
    expect([ids(source.asks()), ids(source.ahead?.())]).toEqual([[`rel`], []]);
});

/* COULD NOT READ IS NOT NOTHING THERE: a maintainer's hook sets that failed to load must not fall off the board. */
it(`keeps what it last saw when a maintainer's hook sets cannot be read, rather than dropping them`, async () => {
    let failing = false;
    const { source, floored } = activateWith(
        () => ({ approvals: [post(`a`)], invalid: [] }),
        () => {
            if (failing) {
                throw new Error(`the daemon is restarting`);
            }
            return { requests: [hookSet(`h`)] };
        },
    );
    await waitFor(() => expect(ids(source.asks())).toEqual([`a`, `hooks:h`]));
    failing = true;
    const before = floored.mock.calls.length;
    await pushed();
    expect(floored.mock.calls.length).toBeGreaterThan(before);
    expect(ids(source.asks())).toEqual([`a`, `hooks:h`]);
});

it(`waits for no answer on a hook set the owner chose to keep off`, () => {
    expect(waitingHooksOf({ requests: [hookSet(`a`), hookSet(`b`, { dismissed: true })] }).map((request) => request.digest)).toEqual([`a`]);
    expect(waitingHooksOf(undefined)).toEqual([]);
});
