import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink, ShareLinksList } from "@intentic/sandbox-contract/schemas/share-link";
import * as actualSandboxRpc from "../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// compat(daemon<1.470.0): a conversation shared Live is a page of `share.*`, which these calls read as a link.

const page: SharedConversation = { id: `plan-3fa9c1d2`, conversationId: `c1`, title: `Plan`, detail: `messages`, sharedAt: 5, messages: 2, url: `https://o/conversations/plan-3fa9c1d2/` };
const link = { id: `k3x9`, title: `a.md` } as ShareLink;
const older: ShareLinksList = { available: false, unavailable: `no-platform`, links: [link] };

let list = older;
const calls: unknown[] = [];
const said =
    <T>(name: string, answer: () => T) =>
    async (input?: unknown): Promise<T> => {
        calls.push([name, input]);
        return answer();
    };
const rpc = fakeSandboxRpc({
    share: {
        list: said(`share.list`, () => ({ shares: [page] })),
        create: said(`share.create`, () => page),
        update: said(`share.update`, () => page),
        remove: said(`share.remove`, () => ({ ok: true as const })),
    },
    shareLinks: {
        list: said(`shareLinks.list`, () => list),
        create: said(`shareLinks.create`, () => link),
        update: said(`shareLinks.update`, () => link),
        remove: said(`shareLinks.remove`, () => ({ ok: true as const })),
        settings: said(`shareLinks.settings`, () => link),
    },
});
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): the pages are read through the window's own plain client; only the daemon stands in.
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: rpc }));
const { createPage, rpcWithPages, withPages } = await import("./olderPages");

beforeEach(() => {
    list = older;
    calls.length = 0;
});

describe(`a sandbox that shares a conversation as a page`, () => {
    it(`lists its pages among the links, each at its own address, open to anyone holding it`, async () => {
        const [first, second] = (await withPages(rpc).list()).links;
        expect(first).toBe(link);
        expect(second).toMatchObject({ title: `Plan`, keptBy: `sandbox`, access: { kind: `link` }, url: page.url, expiresAt: null, source: { kind: `conversation`, conversationId: `c1` } });
    });

    it(`makes, takes again and stops one over the calls it knows, and a link over its own`, async () => {
        const { id } = await createPage({ kind: `conversation`, conversationId: `c1`, detail: `messages`, turns: [`u2`] }, `x`.repeat(100));
        const links = withPages(rpc);
        await links.update({ id });
        await links.remove({ id });
        await links.remove({ id: `k3x9` });
        expect(calls).toEqual([
            [`share.create`, { conversationId: `c1`, detail: `messages`, turns: [`u2`], title: `x`.repeat(80) }],
            [`share.update`, { id: page.id }],
            [`share.remove`, { id: page.id }],
            [`shareLinks.remove`, { id: `k3x9` }],
        ]);
    });

    it(`stops one for an extension only by the extension's own client, which its manifest bounds`, async () => {
        const refused = fakeSandboxRpc({ share: { remove: () => Promise.reject(new Error(`undeclared`)) }, shareLinks: { list: rpc.shareLinks.list } });
        const links = rpcWithPages(refused).shareLinks;
        const [, shared] = (await links.list()).links;
        await expect(links.remove({ id: shared?.id ?? `` })).rejects.toThrow(`undeclared`);
        expect(calls).toEqual([
            [`shareLinks.list`, undefined],
            [`share.list`, undefined],
        ]);
    });
});

it(`asks a sandbox that keeps links itself nothing of pages`, async () => {
    list = { available: true, keepsHere: true, links: [link] };
    expect(await withPages(rpc).list()).toBe(list);
    expect(calls).toEqual([[`shareLinks.list`, undefined]]);
});
