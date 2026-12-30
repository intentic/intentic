import "@intentic/testing/dom";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf, limitationsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { mounting } from "../../../testing/mounting";
import { RouterLinkStub } from "../../../testing/routerLinkStub";

// ModelPicker is tested on its own; stubbed to its footer slot so only the footer mounts here. Its props are kept
// because the lead row (Auto) is a prop, not footer markup, and this binding is what decides whether it exists.
const pickerProps = ref<Record<string, unknown>>({});
jest.doMock(`./ModelPicker.vue`, () => ({
    default: defineComponent({
        inheritAttrs: false,
        setup: (_props, { slots, attrs }) => {
            pickerProps.value = attrs;
            return () => h(`div`, slots[`footer`]?.());
        },
    }),
}));
// Account catalogs live in the shared block; stubbed empty so the footer shows only the runtime's own rows.
jest.doMock(`../accounts/PickerAccounts.vue`, () => ({ default: defineComponent({ setup: () => () => h(`div`) }) }));
// The account rows' composable, as the status line reads it too: nothing refused.
jest.doMock(`../accounts/pickerAccounts`, () => ({
    usePickerAccounts: () => ({
        hasContent: computed(() => false),
        unplacedRefusal: computed(() => undefined),
        routedRows: computed(() => []),
        onKey: computed(() => false),
        choosable: computed(() => false),
    }),
}));
const { default: ChatModelPicker } = await import("./ChatModelPicker.vue");
const { endpointsLoaded, providerModels } = await import("../../../models/providers/providerCatalog");
const { advertisedLoops } = await import("../../../models/providers/offeredLoops");
const { accountsLoaded, providerAccounts } = await import("../../../models/providers/providerAccounts");

// Grok native has limits to disclose, Claude Code none, and Kimi under it no Claude knobs either: nothing to draw at all.
const ROUTED = { provider: `grok`, harness: `native` } as const satisfies { provider: AgentProvider; harness: AgentHarness };
const CEILING = { provider: `claude`, harness: `claude-code` } as const satisfies { provider: AgentProvider; harness: AgentHarness };
const BARE = { provider: `kimi`, harness: `claude-code` } as const satisfies { provider: AgentProvider; harness: AgentHarness };
const limitsOf = (pair: { provider: AgentProvider; harness: AgentHarness }): string[] => limitationsOf(capabilitiesOf(pair.provider, pair.harness));

// The model every mount stands on, so a badge can be published against it.
const MODEL = `a-model`;

// The conversation as this panel reads it: just the refs it binds and the writes it makes, no transcript machinery.
// `live` is a turn running (or parked on a card, `plan`); `open` is whether Auto's question is still open on the chat
// (ComposerSelection.autoOpen): off once its first message waits in the queue.
interface Standing {
    readonly thinking?: boolean;
    readonly auto?: boolean;
    readonly begun?: boolean;
    readonly open?: boolean;
    readonly live?: boolean;
    // The live turn is still being prepared: nothing of it has been sent.
    readonly unspent?: boolean;
    readonly plan?: boolean;
    readonly ran?: string;
}
const conversationOf = (
    pair: { provider: AgentProvider; harness: AgentHarness },
    { auto = false, begun = false, open = true, live = false, unspent = false, plan = false, ran, thinking = false }: Standing = {},
): Conversation =>
    ({
        selection: {
            autoOpen: ref(open),
            sentModel: ref(ran),
            provider: ref(pair.provider),
            harness: ref(pair.harness),
            model: ref(MODEL),
            thinking: ref(thinking),
            fast: ref(false),
            effort: computed(() => ``),
            auto: ref(auto),
            account: ref(undefined),
            capabilities: computed(() => capabilitiesOf(pair.provider, pair.harness)),
            apply: jest.fn(),
        },
        conversationId: `otter-k7mq`,
        alsoOn: ref([]),
        isolated: ref(true),
        workflowId: ref(undefined),
        loopId: ref(undefined),
        fastMode: ref(undefined),
        box: ref(undefined),
        activeModel: ref(null),
        begun: ref(begun),
        transcript: { pendingPlanMessage: ref(plan ? {} : undefined) },
        turn: { streaming: ref(live), generating: computed(() => live && !plan), unspent: ref(unspent) },
    }) as unknown as Conversation;

const mount = mounting();
const open = (pair: { provider: AgentProvider; harness: AgentHarness }, standing: Standing = {}) => {
    const conversation = conversationOf(pair, standing);
    const element = mount(ChatModelPicker, { conversation }, { plugins: [(app) => app.component(`RouterLink`, RouterLinkStub)] });
    // SAFETY: the stub keeps the attrs ChatModelPicker bound, and this one is the function its `unpickable` declares.
    const refused = pickerProps.value[`unpickable`] as (entry: { key?: string; provider: AgentProvider }) => string | false;
    return { element, conversation, refused };
};

// The limits hint's trigger: the parent of the focusable span it sits in (a harness segment is focusable too, so by its look).
const hint = (element: HTMLElement): HTMLElement | undefined => element.querySelector(`.cursor-help[tabindex="0"]`)?.parentElement ?? undefined;
const hovered = async (element: HTMLElement): Promise<string> => {
    hint(element)!.dispatchEvent(new MouseEvent(`mouseenter`));
    await nextTick();
    return document.body.textContent ?? ``;
};
const switches = (element: HTMLElement): HTMLInputElement[] => [...element.querySelectorAll<HTMLInputElement>(`input[role="switch"]`)];

const AUTO = { key: `auto:`, provider: `claude` };

afterEach(() => {
    providerModels.value = { ...providerModels.value, claude: [] };
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    accountsLoaded.value = false;
    endpointsLoaded.value = false;
    advertisedLoops.value = undefined;
});

it(`discloses every limit of the runtime on hover, with the offered loop that lifts them`, async () => {
    const limits = limitsOf(ROUTED);
    const { element } = open(ROUTED);
    expect(hint(element)!.textContent).toBe(`${limits.length}`);
    const card = await hovered(element);
    for (const limit of limits) {
        expect(card).toContain(limit);
    }
    expect(card).toContain(`Run it through Claude Code to lift these.`);

    document.body.replaceChildren();
    // A loop the daemon does not offer is no way out.
    advertisedLoops.value = { grok: [`opencode`] };
    expect(await hovered(open(ROUTED).element)).not.toContain(`to lift these`);
});

it(`says a vendor's terms on a loop it does not list, and nothing where there is nothing to say`, async () => {
    expect(await hovered(open({ provider: `codex`, harness: `claude-code` }).element)).toContain(`Vendor terms`);
    expect(hint(open(CEILING).element)).toBeUndefined();
    // No limit, no knob, and the meter is the composer's: a footer here would be a rule over nothing.
    expect(open(BARE).element.textContent).toBe(``);
});

it(`writes each switch's opposite straight through to the conversation`, () => {
    providerModels.value = { ...providerModels.value, claude: [{ label: `A model`, value: MODEL, badges: [`fast`] }] };
    const { element, conversation } = open(CEILING, { thinking: true });
    const [thinking, fast] = switches(element);
    expect([thinking!.checked, fast!.checked]).toEqual([true, false]);
    thinking!.click();
    fast!.click();
    expect(jest.mocked(conversation.selection.apply).mock.calls).toEqual([[{ kind: `setThinking`, thinking: false }], [{ kind: `setFast`, fast: true }]]);
});

// Only a new chat's opening message is ever read, so anywhere else an armed Auto would answer nothing. The row stays,
// refused in words: withdrawn, a search for "auto" said no such model exists.
it.each<[string, Standing, string | false]>([
    [`nothing sent`, {}, false],
    [`a turn behind it`, { begun: true }, `Picks a model from a new chat's first message. Start a new agent to use it`],
    [`its first message waiting in the queue`, { open: false }, `Picks a model from a new chat's first message. Start a new agent to use it`],
])(`lists Auto on a chat with %s, and refuses it with the reason where it cannot act`, (_name, standing, why) => {
    const { refused } = open(CEILING, standing);
    expect(pickerProps.value).toHaveProperty([`lead-rows`, 0, `key`], AUTO.key);
    expect(refused(AUTO)).toBe(why);
});

// With nothing connected, a press on Auto armed a mode that changed nothing on screen and could never run.
it(`refuses Auto until something here can run`, () => {
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    const { refused } = open(CEILING);
    expect(refused(AUTO)).toBe(`Needs a connected model to choose from`);
    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `ada@acme.dev`, connectedAt: 0 }] };
    expect(refused(AUTO)).toBe(false);
});

// The footer went on offering accounts, thinking and limits for a model Auto had not chosen yet.
it(`ticks Auto while it is armed, and withholds every control over the model underneath`, () => {
    const { element } = open(ROUTED, { auto: true });
    expect(pickerProps.value[`lead-selected`]).toBe(AUTO.key);
    expect(element.textContent).toContain(`Your first message picks what this chat runs on`);
    expect(hint(element)).toBeUndefined();
    expect(switches(element)).toEqual([]);
});

// Opus picked over a plan waiting for approval: the approval carried on with the planning model, and nothing had said so.
it.each<[string, Standing, string | undefined, string | false]>([
    [`nothing runs`, { ran: MODEL }, undefined, false],
    [`a turn runs`, { live: true, ran: MODEL }, `This turn finishes on`, `Pick another provider once this turn ends`],
    [`a plan waits for approval`, { live: true, plan: true, ran: MODEL }, `Approving the plan carries on with`, `Pick another provider once this turn ends`],
    // Nothing of the turn was sent, so the pick is the turn's own.
    [`the turn is still being prepared`, { live: true, unspent: true, ran: MODEL }, undefined, false],
])(`while %s, says what a pick applies to and whether another provider may be picked`, (_name, standing, note, why) => {
    const { element, refused } = open(CEILING, { begun: true, ...standing });
    const said = element.querySelector(`[role="note"]`)?.getAttribute(`aria-label`);
    expect(said === undefined).toBe(note === undefined);
    expect(said ?? ``).toContain(note ?? ``);
    expect(refused({ provider: `codex` })).toBe(why);
    expect(refused({ provider: `claude` })).toBe(false);
});
