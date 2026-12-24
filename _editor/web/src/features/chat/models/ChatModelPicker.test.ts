// Tests that the picker discloses what a runtime can't do (from the record, limitationsOf) without spending
// permanent space: one row with a count, full text on hover. Not about which words the record chose. And that
// the run settings under it ARE the shared control (PickerRunSettings), drawn without the meter this surface
// already keeps beside its model pill.
import "@intentic/testing/dom";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf, limitationsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { IconStub } from "@intentic/ui/testing";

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
const { providerModels } = await import("../../../models/providers/providerCatalog");
const { effortsFor } = await import("../../../models/providers/effortScale");
const { advertisedLoops } = await import("../../../models/providers/offeredLoops");
const providerAccountsModule = await import("../../../models/providers/providerAccounts");
const providerCatalogModule = await import("../../../models/providers/providerCatalog");

// Grok native, the weakest runtime (something to disclose); Claude Code, the ceiling; both from the contract.
const ROUTED = { provider: `grok`, harness: `native` } as const satisfies { provider: AgentProvider; harness: AgentHarness };
const CEILING = { provider: `claude`, harness: `claude-code` } as const satisfies { provider: AgentProvider; harness: AgentHarness };
// The same ceiling under a provider with no Claude knobs: nothing to disclose (no limit, no vendor-terms note), no
// thinking, no fast speed. Codex under Claude Code would carry a terms note, which is something to disclose.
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
    readonly sent?: number;
    readonly open?: boolean;
    readonly live?: boolean;
    // The live turn is still being prepared: nothing of it has been sent.
    readonly unspent?: boolean;
    readonly plan?: boolean;
    readonly ran?: string;
}
const conversationOf = (
    pair: { provider: AgentProvider; harness: AgentHarness },
    { auto = false, sent = 0, open = true, live = false, unspent = false, plan = false, ran, thinking = false }: Standing = {},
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
        fastMode: ref(undefined),
        box: ref(undefined),
        activeModel: ref(null),
        transcript: { messages: ref(Array.from({ length: sent }, () => ({}))), pendingPlanMessage: ref(plan ? {} : undefined) },
        turn: { streaming: ref(live), generating: computed(() => live && !plan), unspent: ref(unspent) },
    }) as unknown as Conversation;

let app: App | undefined;
// The conversation goes back with the element: the run-settings rows are asserted by the writes they make on it.
const mount = (
    pair: { provider: AgentProvider; harness: AgentHarness } = ROUTED,
    standing: Standing = {},
): { element: HTMLElement; conversation: Conversation } => {
    const element = document.createElement(`div`);
    document.body.append(element);
    const held = conversationOf(pair, standing);
    app = createApp({ render: () => h(ChatModelPicker, { conversation: held }) });
    app.component(`Icon`, IconStub);
    // The Auto footer links to the settings job; no router is mounted here, so the link renders as its words.
    app.component(
        `RouterLink`,
        defineComponent({
            setup:
                (_props, { slots }) =>
                () =>
                    h(`a`, slots[`default`]?.()),
        }),
    );
    app.directive(`tooltip`, {});
    app.mount(element);
    return { element, conversation: held };
};

// The live turn's whole sentence, which the status row says short and carries as its accessible name.
const note = (element: HTMLElement): string => element.querySelector(`[role="note"]`)?.getAttribute(`aria-label`) ?? ``;

// The limits hint's trigger: the parent of the focusable span it sits in (a harness segment is focusable too, so by its look).
const hint = (element: HTMLElement): HTMLElement => element.querySelector<HTMLElement>(`.cursor-help[tabindex="0"]`)!.parentElement!;

// The run settings, by the shape a setting has: a switch named by the words of the label it sits in. Read as
// `label → on`, so a test says both which settings exist and which of them are on.
const switchName = (input: HTMLInputElement): string => input.closest(`label`)?.querySelector(`[data-switch-name]`)?.textContent?.trim() ?? ``;
const chips = (element: HTMLElement): Record<string, boolean> =>
    Object.fromEntries([...element.querySelectorAll<HTMLInputElement>(`input[role="switch"]`)].map((input) => [switchName(input), input.getAttribute(`aria-checked`) === `true`]));
const chip = (element: HTMLElement, label: string): HTMLInputElement =>
    [...element.querySelectorAll<HTMLInputElement>(`input[role="switch"]`)].find((candidate) => switchName(candidate) === label)!;

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    providerModels.value = { ...providerModels.value, claude: [] };
});

it(`puts nothing on the toolbar for the runtime's limits but a count, beside the harness it qualifies`, () => {
    const { element } = mount();
    const limits = limitsOf(ROUTED);

    expect(limits.length).toBeGreaterThan(1); // the hint is pointless on a runtime with nothing to say
    // Not a row of its own, not a word: an (i) and the number.
    expect(hint(element).textContent).toBe(`${limits.length}`);
    // The wall this replaced: not a sentence of it is in the panel until asked for.
    for (const limit of limits) {
        expect(element.textContent).not.toContain(limit);
    }
});

it(`hands over every limitation the contract declares, on hover, and takes it back after`, async () => {
    const { element } = mount();
    const limits = limitsOf(ROUTED);

    hint(element).dispatchEvent(new MouseEvent(`mouseenter`));
    await nextTick();
    // The card teleports out of the panel (escapes overlay clipping), so read it off the document.
    for (const limit of limits) {
        expect(document.body.textContent).toContain(limit);
    }

    hint(element).dispatchEvent(new MouseEvent(`mouseleave`));
    await nextTick();
    expect(document.body.textContent).not.toContain(limits[0]);
});

// A limit list with a way out says which: another loop the daemon offers this provider that has none of them.
it(`names the offered loop that lifts every limit, and none the daemon does not offer`, async () => {
    const { element } = mount();

    hint(element).dispatchEvent(new MouseEvent(`mouseenter`));
    await nextTick();
    expect(document.body.textContent).toContain(`Run it through Claude Code to lift these.`);
    hint(element).dispatchEvent(new MouseEvent(`mouseleave`));
    app?.unmount();
    document.body.innerHTML = ``;

    advertisedLoops.value = { grok: [`opencode`] };
    try {
        const narrowed = mount().element;
        hint(narrowed).dispatchEvent(new MouseEvent(`mouseenter`));
        await nextTick();
        expect(document.body.textContent).toContain(limitsOf(ROUTED)[0]!);
        expect(document.body.textContent).not.toContain(`to lift these`);
    } finally {
        advertisedLoops.value = undefined;
    }
});

// The ceiling has nothing to disclose; a row reading 0 would invent a caveat the record doesn't have. The
// footer still draws (extended thinking), so this tests the row, not an empty footer.
it(`says nothing at all when the runtime is the ceiling`, () => {
    expect(limitsOf(CEILING)).toEqual([]);

    const { element } = mount(CEILING);

    expect(element.textContent).toContain(`Extended thinking`);
    expect(element.querySelector(`.cursor-help`)).toBeNull();
    expect(element.querySelector(`[tabindex="0"]`)).toBeNull();
});

/* THE CHIPS ARE THE SHARED CONTROL NOW (PickerRunSettings), and this is what "unified" has to mean on screen. */
it(`asks the thinking question with the shared chip`, () => {
    const { element, conversation } = mount(CEILING);

    expect(chips(element)).toEqual({ "Extended thinking": conversation.selection.thinking.value });
    expect(chip(element, `Extended thinking`).checked).toBe(false);
});

// The state is the switch's own, drawn and spoken: no second pill saying On or Off inside the first.
it(`shows the thinking state on the switch while keeping its accessible name stable`, () => {
    const { element } = mount(CEILING, { thinking: true });
    expect(chip(element, `Extended thinking`).checked).toBe(true);
    expect(chip(element, `Extended thinking`).closest(`label`)?.textContent?.trim()).toBe(`Extended thinking`);
    expect(chips(element)).toEqual({ "Extended thinking": true });
});

// The chip is the whole control: pressing it writes the opposite of what it is showing, and nothing else.
it(`writes the chip's opposite straight through to the conversation`, async () => {
    const { element, conversation } = mount(CEILING);
    expect(chips(element)[`Extended thinking`]).toBe(false);

    chip(element, `Extended thinking`).click();
    await nextTick();

    expect(conversation.selection.apply).toHaveBeenCalledWith({ kind: `setThinking`, thinking: true });
    // No third state to land in: the only two calls this chip can make are the two booleans.
    expect(conversation.selection.apply).toHaveBeenCalledTimes(1);
});

// Speed is the second Claude switch and the same chip, offered only where the catalog publishes the badge.
it(`asks the speed question with the same chip, and writes the press through`, async () => {
    providerModels.value = { ...providerModels.value, claude: [{ label: `A model`, value: MODEL, badges: [`fast`] }] };
    const { element, conversation } = mount(CEILING);

    expect(chips(element)).toEqual({ "Extended thinking": false, "Fast speed": false });

    chip(element, `Fast speed`).click();
    await nextTick();
    expect(conversation.selection.apply).toHaveBeenCalledWith({ kind: `setFast`, fast: true });
});

/* THE METER IS THE ONE CONTROL THIS PICKER LEAVES OUT (`effortRow`), and not a preference: ComposerEffort draws it beside the model pill. */
it(`leaves the reasoning-effort row to the meter beside the model pill`, () => {
    const { element, conversation } = mount(CEILING);

    // The shared control IS drawn here; the meter is the one part of it drawn without.
    expect(chips(element)).toEqual({ "Extended thinking": false });
    // And the rungs exist for this model, so the row is withheld rather than empty.
    expect(effortsFor(CEILING.provider, MODEL, conversation.selection.thinking.value).length).toBeGreaterThan(1);
    expect(element.textContent).not.toContain(`Reasoning effort`);
});

/* AND `hasContent` COUNTS THAT OMISSION, or the footer would draw its rule and its 12px of padding around nothing. */
it(`draws no footer at all when the withheld meter was the only row left`, () => {
    expect(limitsOf(BARE)).toEqual([]);

    const { element, conversation } = mount(BARE);

    expect(effortsFor(BARE.provider, MODEL, conversation.selection.thinking.value).length).toBeGreaterThan(1);
    expect(element.textContent).toBe(``);
});

/* AUTO IS A MODE, NOT A MODEL, and the two facts that make it one: it is always offered where it can act, and while
   it is armed the footer answers nothing about the model underneath — that model is only the fallback. */

const leadLabels = (): string[] => ((pickerProps.value[`lead-rows`] ?? []) as { label: string }[]).map((row) => row.label);

it(`offers Auto on a chat with nothing sent, gated by no setting of the sandbox's`, () => {
    mount(CEILING);

    expect(leadLabels()).toEqual([`Auto`]);
});

// SAFETY: the stub keeps the attrs ChatModelPicker bound, and this one is the function its `unpickable` declares.
const refusal = (): ((entry: { key: string; provider: AgentProvider }) => string | false) =>
    pickerProps.value[`unpickable`] as (entry: { key: string; provider: AgentProvider }) => string | false;
const AUTO_ROW = { key: `auto:`, provider: `claude` as const };
const NEW_CHAT_ONLY = `Picks a model from a new chat's first message. Start a new agent to use it`;

// chatRoute.ts reads the OPENING message and never asks again, so on a chat already under way an armed row would ask a
// question nothing will answer and disarm itself at the next send. Listed and refused, saying where Auto is: withdrawn,
// a member who searched "auto" on a chat under way read "no model matches" as Auto being withheld from them.
it(`lists Auto on a chat with a turn behind it, refused with the way to it`, () => {
    mount(CEILING, { sent: 1 });

    expect(leadLabels()).toEqual([`Auto`]);
    expect(refusal()(AUTO_ROW)).toBe(NEW_CHAT_ONLY);
});

// A first message booked for later went to the sandbox with its model: a reading armed now would read nothing.
it(`refuses Auto on a chat whose first message already waits in its queue`, () => {
    mount(CEILING, { open: false });

    expect(leadLabels()).toEqual([`Auto`]);
    expect(refusal()(AUTO_ROW)).toBe(NEW_CHAT_ONLY);
});

it(`leaves Auto pickable on a chat with nothing sent`, () => {
    mount(CEILING);

    expect(refusal()(AUTO_ROW)).toBe(false);
});

/* A PICK MADE WHILE A TURN IS LIVE IS FOR THE NEXT ONE, AND THE PANEL SAYS SO BEFORE THE PRESS. */

it(`says the running turn finishes on its own model, by name`, () => {
    const { element } = mount(CEILING, { live: true, sent: 1, ran: MODEL });

    // One short line on the status row; the whole sentence, model named, is its hover and its accessible name.
    expect(element.textContent).toContain(`Applies from your next message`);
    expect(note(element)).toContain(`This turn finishes on`);
    expect(note(element)).toContain(`applies from your next message`);
});

// The trap reported: Opus picked over a plan waiting for approval, the approval carried on with the planning model.
// Nothing of the turn has been sent, so a pick is the turn's own: it moves there, and no other provider is refused.
it(`takes a pick for the running turn itself while nothing of it was sent`, () => {
    const { element } = mount(CEILING, { live: true, unspent: true, sent: 1, ran: MODEL });

    expect(element.textContent).not.toContain(`Applies from your next message`);
    // SAFETY: the stub keeps the attrs ChatModelPicker bound, and this one is the function its `unpickable` declares.
    const refused = pickerProps.value[`unpickable`] as (entry: { provider: AgentProvider }) => string | false;
    expect(refused({ provider: `codex` })).toBe(false);
});

it(`says an approval carries on with the model the plan was written on`, () => {
    const { element } = mount(CEILING, { live: true, plan: true, sent: 1, ran: MODEL });

    expect(note(element)).toContain(`Approving the plan carries on with`);
});

it(`says nothing about the next message while nothing runs`, () => {
    const { element } = mount(CEILING, { sent: 1, ran: MODEL });

    expect(element.textContent).not.toContain(`Applies from your next message`);
    expect(element.querySelector(`[role="note"]`)).toBeNull();
});

// Another provider is refused mid-turn; the row says why where its description would be, rather than greying out.
it(`gives the list the reason another provider is refused mid-turn`, () => {
    mount(CEILING, { live: true, sent: 1 });
    // SAFETY: the stub keeps the attrs ChatModelPicker bound, and this one is the function its `unpickable` declares.
    const refused = pickerProps.value[`unpickable`] as (entry: { provider: AgentProvider }) => string | false;

    expect(refused({ provider: `codex` })).toBe(`Pick another provider once this turn ends`);
    expect(refused({ provider: `claude` })).toBe(false);
});

// The reported "nothing changes": with nothing connected Auto armed a mode with no model to pick from, and the pill
// went on saying the same. It is listed, refused with its reason, until anything here can run.
it(`refuses Auto with its reason while nothing here can run, and offers it once something can`, () => {
    const { accountsLoaded, providerAccounts } = providerAccountsModule;
    const { endpointsLoaded } = providerCatalogModule;
    accountsLoaded.value = true;
    endpointsLoaded.value = true;
    mount(CEILING);
    // SAFETY: the stub keeps the attrs ChatModelPicker bound, and this one is the function its `unpickable` declares.
    const refused = pickerProps.value[`unpickable`] as (entry: { key: string; provider: AgentProvider }) => string | false;
    const auto = { key: `auto:`, provider: `claude` as const };

    expect(refused(auto)).toBe(`Needs a connected model to choose from`);

    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `ada@acme.dev`, connectedAt: 0 }] };
    expect(refused(auto)).toBe(false);
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
});

it(`ticks Auto rather than a model row while it is armed`, () => {
    mount(CEILING, { auto: true });

    expect(pickerProps.value[`lead-selected`]).toBe(`auto:`);
});

// The whole bug this replaced: the footer went on offering accounts, thinking and this runtime's limits for a model
// Auto had not chosen yet, so the panel answered questions about the wrong model.
it(`says what Auto will do and withholds every control over the model underneath`, () => {
    const { element } = mount(ROUTED, { auto: true });

    expect(limitsOf(ROUTED).length).toBeGreaterThan(1);
    expect(element.textContent).toContain(`Your first message picks what this chat runs on`);
    expect(element.textContent).toContain(`Choose which model does the reading`);
    expect(element.querySelector(`.cursor-help`)).toBeNull();
    expect(chips(element)).toEqual({});
});

/* THE VENDOR'S TERMS RIDE QUIETLY: in the harness's one hover card, only where the vendor has said something. */

it(`notes a loop its vendor does not list, behind the harness's (i) and nowhere louder`, async () => {
    const { element } = mount({ provider: `codex`, harness: `claude-code` });

    expect(element.textContent).not.toContain(`Vendor terms`);
    hint(element).dispatchEvent(new MouseEvent(`mouseenter`));
    await nextTick();
    expect(document.body.textContent).toContain(`Vendor terms`);
});

it(`says nothing about terms where the vendor sanctions the loop`, () => {
    const { element } = mount(CEILING);

    expect(element.querySelector(`.cursor-help`)).toBeNull();
});
