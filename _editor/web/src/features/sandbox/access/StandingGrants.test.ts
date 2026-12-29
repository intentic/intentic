// Access ▸ Allowed as its reader works it: each standing yes in words with its own Revoke, a conversation's whole set
// taken back at once, a refusal said where the row is, and the same list from a sandbox older than `grants`.
import "@intentic/testing/dom";
import {
    ConversationGrantRevokeSchema,
    OwnerGrantRevokeSchema,
    StackSecretsRevokeSchema,
    type StandingGrant,
    type StandingGrants,
} from "@intentic/sandbox-contract/schemas/standing-grants";
import { waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { mounting } from "../../../testing/mounting";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";

const draw = mounting();

let answer: StandingGrants;
const revokeGrant = jest.fn(async (_yes: unknown) => ({ ok: true }));
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: namedSandboxRpc(async (procedure, input) => {
        switch (procedure) {
            case `needs.grants`:
                return answer;
            case `needs.revokeGrant`:
                return revokeGrant(input);
            default:
                return { extensions: [], invalid: [], pending: [], updateDefaults: { updates: `notify`, advisories: `auto-disable` } };
        }
    }),
}));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: ref({ name: `box`, tier: `owner` }), activeSandboxId: ref(`s1`), daemonUrl: ref(`https://box.example.test`), reachable: ref(true) }),
}));
jest.doMock(`../../../models/fleet/useAgents`, () => ({
    useAgents: () => ({
        fleet: ref([{ id: `c1`, title: `Checkout`, status: `idle` }]),
        archiveLoading: ref(false),
        loadArchived: async () => undefined,
        agentById: (id: string) => (id === `c1` ? { id, title: `Checkout`, status: `idle` } : undefined),
    }),
}));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: `owner@example.com` }) }) }));

const { default: StandingGrantsView } = await import("./StandingGrants.vue");
const { forgetOperations } = await import("../../../workbench/operations/operations");
const { queryClient } = await import("../../../lib/queryPersistence");

const shown = (): string => document.body.textContent ?? ``;
const revokes = (label = `Revoke`): HTMLButtonElement[] => [...document.body.querySelectorAll(`button`)].filter((button) => button.textContent?.trim() === label);

const mount = async (standing: Partial<StandingGrants>, drawn: string): Promise<void> => {
    answer = { conversations: [], ownerWide: [], unreadable: [], ...standing };
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    draw(StandingGrantsView, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(VueQueryPlugin, { queryClient }), (app) => app.use(router)] });
    await waitFor(() => expect(shown()).toContain(drawn));
};

afterEach(() => {
    revokeGrant.mockReset();
    revokeGrant.mockResolvedValue({ ok: true });
    queryClient.clear();
    forgetOperations();
});

const INSTALLS: StandingGrant = { id: `i1`, kind: `install`, conversationId: `c1`, at: 2, by: `owner@example.com` };
const RULE: StandingGrant = { id: `r1`, kind: `rule`, conversationId: `c1`, what: `ask GET x`, capability: `github`, said: `GET x with GitHub`, at: 3 };
const LINE: StandingGrant = { id: `p1`, kind: `command-policy`, what: `Deleting build directories is fine.`, at: 1 };

it(`revokes the one permission pressed, or every one a conversation holds`, async () => {
    await mount({ grants: [RULE, INSTALLS] }, `May make requests like GET x with GitHub without asking`);

    // The one that reaches further leads, whichever was given last.
    revokes()[1]?.click();
    await waitFor(() => expect(revokeGrant.mock.calls).toEqual([[RULE]]));

    revokeGrant.mockClear();
    revokes(`Revoke all`)[0]?.click();
    await waitFor(() => expect(revokeGrant.mock.calls).toEqual([[INSTALLS], [RULE]]));
});

// Until 2026-12-27 it was said under the conversations, which is not drawn while none of them holds a yes.
it.each([
    [`the whole sandbox`, LINE, `Safety policy: Deleting build directories is fine.`],
    [`one conversation`, INSTALLS, `May install packages without asking`],
])(`says a refused revoke of a yes for %s, where its row is`, async (_scope, yes, label) => {
    revokeGrant.mockRejectedValue(new Error(`the ledger is read-only`));
    await mount({ grants: [yes] }, label);

    revokes()[0]?.click();
    await waitFor(() => expect(shown()).toContain(`Could not revoke it.`));
    expect(shown()).toContain(`the ledger is read-only`);
    expect(shown()).toContain(label);
});

it(`lists a kind it does not know by what it names, and revokes it like any other`, async () => {
    const later: StandingGrant = { id: `n1`, kind: `kind-of-next-year`, what: `Something new`, covers: [`one thing`], at: 1 };
    await mount({ grants: [later] }, `Something new`);
    revokes()[0]?.click();
    await waitFor(() => expect(revokeGrant.mock.calls).toEqual([[later]]));
});

it(`names an approved set by what is in it, and counts each kind`, async () => {
    const set = (id: string, covers: string[]): StandingGrant => ({ id, kind: `hook-set`, what: id, covers, at: 1 });
    await mount({ grants: [set(`s`, [`MCP server db: node ./db.js`]), set(`b`, [`Stop: ./done.sh`, `MCP server db: node ./db.js`])] }, `Hooks and MCP servers`);
    expect(document.body.textContent).toContain(`Project MCP servers1 server · `);
    expect(document.body.textContent).toContain(`Hooks and MCP servers1 hook · 1 server · `);
});

// Such a sandbox reads no id: what is sent has to name the yes in the shape its own route takes.
it(`lists what a sandbox older than the list answers, and revokes each by what it names`, async () => {
    const digest = `a`.repeat(64);
    await mount(
        {
            conversations: [
                {
                    conversationId: `c1`,
                    installs: true,
                    secrets: [`stripe`],
                    tools: [`Bash`],
                    everything: true,
                    autoApprove: true,
                    rules: [{ capability: `github`, rule: `ask GET x`, said: `GET x with GitHub` }],
                    by: `ada@acme.dev`,
                    updatedAt: 5,
                    releases: [{ subject: `deploy key`, approvedBy: `ada@acme.dev`, at: 4 }],
                },
            ],
            ownerWide: [
                { kind: `command-policy`, line: `Deleting build directories is fine.`, at: 3 },
                { kind: `hook-set`, digest, hooks: [`PreToolUse: ./guard.sh`], at: 2 },
                { kind: `extension`, id: `acme.toolbox`, powers: [`runs a backend`], at: 1 },
            ],
            stacks: [{ repo: `shop`, stack: `web`, device: `studio`, secrets: [`DB_URL`], grantedAt: `1970-01-01T00:00:00.000Z` }],
        },
        `web on studio`,
    );
    for (const button of revokes()) {
        button.click();
    }
    await waitFor(() => expect(revokeGrant).toHaveBeenCalledTimes(11));

    const sent = revokeGrant.mock.calls.map(([yes]) => yes);
    const own = { conversationId: `c1` };
    expect(sent.slice(0, 3).map((yes) => OwnerGrantRevokeSchema.parse(yes))).toEqual([
        { kind: `command-policy`, what: `Deleting build directories is fine.` },
        { kind: `hook-set`, what: digest },
        { kind: `extension`, what: `acme.toolbox` },
    ]);
    expect(StackSecretsRevokeSchema.parse(sent[3])).toEqual({ kind: `stack`, repo: `shop`, stack: `web`, device: `studio` });
    expect(sent.slice(4).map((yes) => ConversationGrantRevokeSchema.parse(yes))).toEqual([
        { ...own, kind: `auto-approve`, what: `` },
        { ...own, kind: `everything`, what: `` },
        { ...own, kind: `install`, what: `` },
        { ...own, kind: `secret`, what: `stripe` },
        { ...own, kind: `tool`, what: `Bash` },
        { ...own, kind: `rule`, what: `ask GET x`, capability: `github` },
        { ...own, kind: `release`, what: `deploy key` },
    ]);
});
