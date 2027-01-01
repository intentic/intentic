import "@intentic/testing/dom";
import type { ApprovalsList, ApprovalSummary, ApprovalUpsert } from "@intentic/sandbox-contract/schemas/approvals";
import type { IntenticApi } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";

// One item opened on its card of the board: what a press sends, and that the card stays under the hand that pressed it.

await import("@intentic/testing/bun-vue");
const { createApp, h, nextTick } = await import("vue");
const { resetSandboxScope } = await import("@intentic/extension-api");
const { fakeSessionApi } = await import("@intentic/extension-api/session-testing");
const { extensionIdOf } = await import("@intentic/extension-manifest");
const { registerExtensionMessages } = await import("@intentic/extension-ui/i18n");
const { Icon } = await import("@intentic/extension-ui");
const { bindHost } = await import("./host");
const { messages } = await import("./i18n");
const { manifest } = await import("./manifest");
const { QueryClient, useQuery, VueQueryPlugin } = await import("@tanstack/vue-query");
const { default: Whole } = await import("./Whole.vue");
const { asksOf } = await import("./board/asks");
const { justApproved } = await import("./writes/justApproved");
await registerExtensionMessages(extensionIdOf(manifest), messages);

const HOLD_MS = 10_000;
const LIMIT = { limit: 20, count: `weighted` } as const;

// A daemon holding one queue: a yes with no date is given the hold, as its own upsert route does.
const daemon = (items: readonly ApprovalSummary[], over: Partial<ApprovalsList> = {}) => {
    let held = items;
    const sent: ApprovalUpsert[] = [];
    const list = (): ApprovalsList => ({ approvals: [...held], invalid: [], ...over });
    const upsert = async (item: ApprovalUpsert) => {
        sent.push(item);
        const kept = { ...item, scheduledAt: item.scheduledAt ?? (item.status === `approved` ? Date.now() + HOLD_MS : undefined) } as ApprovalSummary;
        held = held.map((one) => (one.id === item.id ? kept : one));
        return { ok: true as const };
    };
    return { list, upsert, sent };
};

const unmounts: (() => void)[] = [];
afterEach(() => {
    for (const unmount of unmounts.splice(0)) {
        unmount();
    }
    document.body.replaceChildren();
});

const open = async (id: string, { list, upsert }: ReturnType<typeof daemon>, role = `owner`): Promise<HTMLElement> => {
    resetSandboxScope();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const answers: Readonly<Record<string, () => Promise<unknown>>> = { "approvals.list": async () => list(), "approvals.hookRequests": async () => ({ requests: [] }) };
    bindHost({
        ...fakeSessionApi().api,
        models: { agentRun: () => ({ model: `` }) },
        links: { browsers: () => `/browsers`, agent: () => `/agent` },
        href: (link: string) => link,
        navigate: () => undefined,
        sandbox: {
            role: () => role,
            readKey: (procedure: string) => [procedure],
            key: (...parts: unknown[]) => parts,
            rpc: { approvals: { list: answers[`approvals.list`], hookRequests: answers[`approvals.hookRequests`], upsert }, automations: { pendingList: async () => ({ approvals: [], unreadable: [] }) }, extensions: { list: async () => ({ extensions: [] }) } },
            query: (spec: Parameters<typeof useQuery>[0]) => {
                const query = useQuery(spec, client);
                return { query, error: query.error, loaded: { value: { state: `ready` } } };
            },
        },
    } as unknown as IntenticApi);
    const host = document.body.appendChild(document.createElement(`div`));
    const app = createApp({ render: () => h(Whole, { id }) });
    app.use(VueQueryPlugin, { queryClient: client }).component(`Icon`, Icon).directive(`tooltip`, {});
    app.mount(host);
    unmounts.push(() => app.unmount());
    await nextTick();
    return host;
};
const button = (host: HTMLElement, name: string): HTMLButtonElement | undefined => [...host.querySelectorAll(`button`)].find((one) => one.textContent?.trim() === name);
const press = async (host: HTMLElement, name: string): Promise<void> => (await waitFor(() => button(host, name) ?? Promise.reject(new Error(`no "${name}"`)))).click();

const post = (id: string, over: Partial<ApprovalSummary> = {}): ApprovalSummary => ({ id, kind: `post`, platform: `x`, content: `Refunds land today`, status: `proposed`, ...over }) as ApprovalSummary;

it(`counts a yes down on the card it was pressed on, and takes it back there`, async () => {
    const queue = daemon([post(`a`)]);
    const host = await open(`a`, queue);
    await press(host, `Approve`);
    await waitFor(() => expect(host.textContent).toContain(`Goes ahead in`));
    // The board keeps the card for it: on its way, it would have left for Up next as it was pressed.
    expect(asksOf({ list: queue.list() }, Date.now(), justApproved()).map(({ id }) => id)).toEqual([`a`]);
    await press(host, `Hold back`);
    await waitFor(() => expect(button(host, `Approve`)).toBeDefined());
    expect(queue.sent.map(({ status, scheduledAt }) => [status, scheduledAt])).toEqual([[`approved`, undefined], [`proposed`, undefined]]);
});

it(`offers no yes to a post past the limit the daemon holds it to, and says by how much`, async () => {
    const host = await open(`long`, daemon([post(`long`, { content: `Refunds land the very same day` } as Partial<ApprovalSummary>)], { postLimits: { long: LIMIT } }));
    await waitFor(() => expect(host.textContent).toContain(`30 / 20, too long to post`));
    expect(button(host, `Approve`)?.disabled).toBe(true);
});

it(`shows a reader below maintainer the whole of it, and nothing to press`, async () => {
    const host = await open(`a`, daemon([post(`a`, { status: `done`, finishedAt: 1, result: `https://x.com/acme/1` })]), `viewer`);
    await waitFor(() => expect(host.textContent).toContain(`Refunds land today`));
    expect(host.querySelector(`a[href="https://x.com/acme/1"]`)).not.toBeNull();
    expect(host.querySelectorAll(`button`)).toHaveLength(0);
});
