// The Access tab's conversation permissions: which conversation each yes belongs to and whether it can still use it, each
// yes in words with its own Revoke, and a conversation's whole set taken back at once.
import "@intentic/testing/dom";
import type { GrantRevoke, StandingGrants } from "@intentic/sandbox-contract/schemas/standing-grants";
import PrimeVue from "primevue/config";
import { nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

// The sandbox open; no route of the shell is on screen, so a conversation's page is the one inside it.
const BOX = `a1b2c3d4e5f6`;

type StandingConversation = StandingGrants["conversations"][number];

const standing = ref<readonly StandingConversation[]>([]);
const revoked: GrantRevoke[] = [];
jest.doMock(`./useStandingGrants`, () => ({
    useStandingGrants: () => ({
        conversations: standing,
        // The yeses that name no conversation have a group of their own (SandboxAccess.test.ts covers it); none here.
        ownerWide: ref([]),
        stacks: ref([]),
        unreadable: ref([]),
        error: ref(undefined),
        revoke: {
            mutateAsync: async (grant: GrantRevoke) => {
                revoked.push(grant);
            },
        },
    }),
}));

// Two halves of the roster, as the fleet store keeps them: what is on the board, and what was put away. The archive is
// read only when a conversation here is on neither.
interface Agent {
    id: string;
    title?: string;
    status: `idle` | `running`;
    archivedAt?: number;
}
const fleet = ref<Agent[]>([]);
const loadArchived = jest.fn(async () => undefined);
jest.doMock(`../../../models/fleet/useAgents`, () => ({
    useAgents: () => ({
        fleet,
        archiveLoading: ref(false),
        loadArchived: () => loadArchived(),
        agentById: (id: string) => fleet.value.find((agent) => agent.id === id),
    }),
}));
jest.doMock(`../../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: `owner@example.com` }) }) }));

const { default: StandingGrantsView } = await import("./StandingGrants.vue");
const { forgetOperations } = await import("../../../workbench/operations/operations");

const conversation = (conversationId: string, over: Partial<StandingConversation> = {}): StandingConversation => ({
    conversationId,
    installs: false,
    secrets: [],
    tools: [],
    everything: false,
    autoApprove: false,
    rules: [],
    releases: [],
    ...over,
});

const mount = async (): Promise<void> => {
    activeSandboxId.value = BOX;
    draw(StandingGrantsView, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }))] });
    await settle();
};

const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 3; tick += 1) {
        await nextTick();
    }
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};

const buttons = (label: string): HTMLElement[] =>
    [...document.body.querySelectorAll<HTMLElement>(`button, a`)].filter((button) => button.textContent?.trim() === label);
// The conversation rows in the order drawn, by the title each leads with.

afterEach(() => {
    standing.value = [];
    fleet.value = [];
    revoked.length = 0;
    loadArchived.mockClear();
    forgetOperations();
});

it(`revokes the one permission pressed, or every one a conversation holds`, async () => {
    fleet.value = [{ id: `c1`, title: `Checkout`, status: `idle` }];
    standing.value = [
        conversation(`c1`, { installs: true, rules: [{ capability: `github`, rule: `ask GET x`, said: `GET x with GitHub` }] }),
    ];
    await mount();

    buttons(`Revoke`)[1]?.click();
    await settle();
    expect(revoked).toEqual([{ conversationId: `c1`, kind: `rule`, what: `ask GET x`, capability: `github` }]);

    revoked.length = 0;
    buttons(`Revoke all`)[0]?.click();
    await settle();
    expect(revoked).toEqual([
        { conversationId: `c1`, kind: `install`, what: `` },
        { conversationId: `c1`, kind: `rule`, what: `ask GET x`, capability: `github` },
    ]);
});
