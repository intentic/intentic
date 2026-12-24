import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { effectScope, type EffectScope, nextTick } from "vue";
import { Conversation } from "../../conversations/session/conversation";
import type { HeldPick } from "../../conversations/session/selectionReducer";
import { conversations } from "../../conversations/tabs/useChat-tabs";
import { followHeardPicks } from "./heardPicks";
import { setAgents } from "../useAgents-registry";

// A pick made in another window, or before this one opened, as the card carries it to every composer on the chat.

let rev = 0;
const board = async (picked: HeldPick | undefined): Promise<void> => {
    const card: AgentSummary = {
        id: `c-1`,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        ...(picked === undefined ? {} : { picked }),
    };
    setAgents([card], (rev += 1));
    await nextTick();
};

let scope: EffectScope;
const open = (): Conversation => {
    const conversation = new Conversation(`c-1`);
    conversation.registered.value = true;
    conversation.session.value = { id: `s-1`, provider: `claude`, account: `home`, harness: `native` };
    conversation.selection.apply({ kind: `set`, picks: { provider: `claude`, model: `opus`, account: `home` } });
    conversations.value = [conversation];
    return conversation;
};
const standsAt = ({ selection }: Conversation) => ({ provider: selection.provider.value, model: selection.model.value, account: selection.account.value });

beforeEach(() => {
    resetSandboxScope();
    scope = effectScope();
    scope.run(followHeardPicks);
});
afterEach(() => {
    scope.stop();
});

it(`moves the composer to a pick made in another window, once, without telling the sandbox again`, async () => {
    const conversation = open();
    const told = jest.spyOn(conversation.selection.teller, `tell`);
    await board({ agent: `claude`, harness: `native`, model: `opus`, account: `work` });
    expect(standsAt(conversation)).toEqual({ provider: `claude`, model: `opus`, account: `work` });
    expect(conversation.selection.accountPicked.value).toBe(true);
    expect(told).not.toHaveBeenCalled();

    // The same pick on the next frame does not take back what the reader picks here meanwhile.
    conversation.selection.apply({ kind: `set`, picks: { model: `sonnet` } });
    await board({ agent: `claude`, harness: `native`, model: `opus`, account: `work` });
    expect(conversation.selection.model.value).toBe(`sonnet`);
});

it(`leaves a composer whose own pick is on its way: the card still says the one before it`, async () => {
    const conversation = open();
    conversation.selection.teller.telling.value = true;
    await board({ agent: `codex`, harness: `native`, model: `gpt-6` });
    expect(standsAt(conversation)).toEqual({ provider: `claude`, model: `opus`, account: `home` });

    // Answered: what the card then says is the last word.
    conversation.selection.teller.telling.value = false;
    await nextTick();
    expect(standsAt(conversation)).toMatchObject({ provider: `codex`, model: `gpt-6` });
});

it(`leaves a composer whose pick is moving a turn not yet sent, as the card changes under it`, async () => {
    const conversation = open();
    conversation.turn.moves.moving.value = true;
    await board({ agent: `codex`, harness: `native`, model: `gpt-6` });
    expect(standsAt(conversation)).toEqual({ provider: `claude`, model: `opus`, account: `home` });
    conversation.turn.moves.moving.value = false;
    await nextTick();
    expect(standsAt(conversation)).toMatchObject({ provider: `codex`, model: `gpt-6` });
});

it(`says nothing to a chat whose card never held a pick`, async () => {
    const conversation = open();
    const applied = jest.spyOn(conversation.selection, `apply`);
    await board(undefined);
    expect(applied).not.toHaveBeenCalled();
});

it(`takes a spent hand pick down once the turn that ran on it has begun`, async () => {
    const conversation = open();
    await board({ agent: `claude`, harness: `native`, model: `opus`, account: `work` });
    await board(undefined);
    expect(conversation.selection.accountPicked.value).toBe(false);
});
