import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, ref, shallowRef } from "vue";
import * as vueRouter from "vue-router";
import { waitFor } from "@intentic/testing/bun";
import * as actualSandboxRpc from "../../../../../client/sandbox/sandboxRpc";
import { commandResultOf } from "../../../../../models/conversations/commands/commandResult";
import { conversationView } from "../../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import * as agentActions from "../../../../../models/fleet/agentActions";
import * as agents from "../../../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { type ModelOption, providerModels } from "../../../../../models/providers/providerCatalog";
import { fleetAgent } from "../../../../../testing/fleetAgent";
import { inSetup } from "../../../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../../../testing/sandboxRpcFake";
import { InputHistory } from "../../../drafts/inputHistory";
import { useComposerCommands } from "../composerCommands";

// Pins what Send does with a `/` command the composer answers itself: nothing reaches the agent, the box empties into the
// recall ring, and the answer is a control, a setting or a card; anything else goes on to the send it wraps.

const effects = {
    startAgent: jest.fn(),
    push: jest.fn(),
    rename: jest.fn<(id: string, title: string) => Promise<void>>(),
    newTopic: jest.fn<(input: { readonly id: string }) => Promise<{ ok: true }>>(async () => ({ ok: true })),
    writeClipboard: jest.fn<(text: string) => Promise<boolean>>(async () => true),
};
jest.doMock(`@intentic/ui/clipboard`, () => ({ writeClipboard: effects.writeClipboard }));
jest.doMock(`vue-router`, () => ({ ...vueRouter, useRouter: () => ({ push: effects.push }) }));
jest.doMock(`../../../../../models/fleet/agentActions`, () => ({ ...agentActions, startAgent: effects.startAgent }));
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../../../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ agents: { newTopic: effects.newTopic } }) }));
const { useAgents } = agents;
// The chat's card as the board holds it; none for the ordinary draft these tests type into.
const card = shallowRef<FleetAgent>();
jest.doMock(`../../../../../models/fleet/useAgents`, () => ({ ...agents, useAgents: () => ({ ...useAgents(), rename: effects.rename, agentById: () => card.value }) }));

const composerOf = (messages: readonly ChatMessage[] = []) => {
    const chat = new Conversation(`c1`);
    const host = {
        view: {
            ...conversationView(computed(() => chat)),
            messages: computed(() => messages),
        },
        modelOpen: ref(false),
        voiceAgent: ref(false),
        history: shallowRef(new InputHistory(`commands-test`)),
        grow: jest.fn(),
    };
    const { result: commands } = inSetup(() => useComposerCommands(host));
    const submit = jest.fn<(options?: { readonly now?: boolean }) => void>();
    const send = commands.intercept({ submit });
    return {
        chat,
        host,
        submit,
        run: (text: string) => {
            chat.draft.value = text;
            send.submit();
            return commandResultOf(chat).value;
        },
    };
};

afterEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    card.value = undefined;
    resetSandboxScope();
});

describe(`a command the composer answers itself`, () => {
    it(`sends nothing, empties the box into the recall ring, and leaves its answer under the alias typed`, () => {
        const { chat, host, submit, run } = composerOf();
        expect(run(`/cost`)).toEqual({ kind: `usage`, typed: `cost` });
        expect([submit.mock.calls.length, chat.draft.value, host.history.value.recallable]).toEqual([0, ``, true]);
    });

    it(`opens the model picker for /model, saying why when the name is on no list`, () => {
        const bare = composerOf();
        expect([bare.run(`/model`), bare.host.modelOpen.value]).toEqual([undefined, true]);
        const unknown = composerOf();
        expect([unknown.run(`/model no-such-model`), unknown.host.modelOpen.value]).toEqual([
            expect.objectContaining({ kind: `note`, tone: `warning` }),
            true,
        ]);
    });

    it(`does each by its own door: a new chat, the settings, the last reply copied`, () => {
        const { run } = composerOf([
            { id: 2, role: `assistant`, text: `Here is the plan.` },
            { id: 3, role: `notice`, text: `Stopped.` },
        ]);
        for (const text of [`/clear`, `/new`, `/settings`, `/copy`]) {
            run(text);
        }
        expect([effects.startAgent.mock.calls.length, effects.push.mock.calls.length, effects.writeClipboard.mock.calls]).toEqual([
            2,
            1,
            [[`Here is the plan.`]],
        ]);
    });

    it(`starts a new topic in a long-lived chat for /clear, rather than leaving it for another`, async () => {
        card.value = fleetAgent(`c1`, { longLived: true });
        const { chat, submit, run } = composerOf();
        run(`/clear`);
        await waitFor(() => expect(commandResultOf(chat).value).toEqual(expect.objectContaining({ kind: `note`, typed: `clear`, text: expect.stringContaining(`new topic`) })));
        expect(effects.newTopic.mock.calls[0]?.[0]).toEqual({ id: `c1` });
        expect([effects.startAgent.mock.calls.length, submit.mock.calls.length]).toEqual([0, 0]);
    });

    it(`renames this chat to the words after /rename, and asks for them when there are none`, () => {
        const { run } = composerOf();
        run(`/rename Login bug`);
        expect(run(`/rename`)).toMatchObject({ kind: `note`, tone: `warning` });
        expect(effects.rename.mock.calls).toEqual([[`c1`, `Login bug`]]);
    });

    // There is one mode, so asking for a plan is words like any other (2026-12-30).
    it(`leaves /plan to the agent, as the reader wrote it`, () => {
        const { chat, submit, run } = composerOf();
        expect(run(`/plan add a login page`)).toBeUndefined();
        expect([submit.mock.calls.length, chat.draft.value]).toEqual([1, `/plan add a login page`]);
    });
});

// `/effort` on a model endpoint reads what its Reasoning field declares, which the daemon stamps on the catalog row.
describe(`/effort`, () => {
    const onLab = (reasoning?: ModelOption[`reasoning`]) => {
        const row: ModelOption = { label: `gpt-oss 20B`, value: `gpt-oss:20b`, ...(reasoning === undefined ? {} : { reasoning }) };
        providerModels.value = { ...providerModels.value, "endpoint/lab": [row] };
        const composer = composerOf();
        composer.chat.selection.apply({ kind: `set`, picks: { provider: `endpoint/lab`, model: `gpt-oss:20b`, effortPick: `high` } });
        return composer;
    };

    it(`clears an explicit effort, even on a model offering none, naming the default where one is declared`, () => {
        const { chat, run } = onLab();
        run(`/effort default`);
        expect([chat.selection.effortPick.value, chat.selection.effort.value]).toEqual([``, ``]);
        expect(onLab({ mode: `inherit`, allowedEfforts: [`low`, `high`], defaultEffort: `low` }).run(`/effort default`)).toMatchObject({
            text: expect.stringContaining(`Low`),
        });
    });

    it(`sets a tier the endpoint declares, and says why it sets no other`, () => {
        const { chat, run } = onLab({ mode: `inherit`, allowedEfforts: [`low`, `medium`, `high`] });
        run(`/effort medium`);
        expect(chat.selection.effort.value).toBe(`medium`);
        const refused = (text: string) => ({ kind: `note`, tone: `warning`, text: expect.stringContaining(text) });
        expect(run(`/effort max`)).toMatchObject(refused(`low, medium, high, default`));
        expect(chat.selection.effort.value).toBe(`medium`);
        expect(onLab().run(`/effort high`)).toMatchObject(refused(`allowedEfforts in the endpoint's Reasoning field`));
        expect(onLab({ mode: `omit` }).run(`/effort`)).toMatchObject(refused(`its Reasoning field says omit`));
    });
});

it(`lets anything else go on to the send, putting the last answer away`, () => {
    const { chat, host, submit, run } = composerOf();
    expect(run(`/status`)?.kind).toBe(`status`);
    expect(run(`/ext/deployments looks broken`)).toBeUndefined();
    expect([submit.mock.calls.length, chat.draft.value]).toEqual([1, `/ext/deployments looks broken`]);
    // One the agent publishes, and words placed as the agent's own, which are text.
    chat.availableCommands.value = [{ name: `todo`, description: ``, builtin: false }];
    run(`/todo buy milk`);
    host.voiceAgent.value = true;
    run(`/usage`);
    expect(submit).toHaveBeenCalledTimes(3);
});
