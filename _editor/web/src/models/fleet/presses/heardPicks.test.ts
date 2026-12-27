import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { effectScope, type EffectScope, nextTick } from "vue";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import { Conversation } from "../../conversations/session/conversation";
import type { HeldPick } from "../../conversations/session/selectionReducer";
import { conversations } from "../../conversations/tabs/useChat-tabs";
import { followHeardPicks } from "./heardPicks";
import { setAgents } from "../useAgents-registry";

// A pick made in another window, or before this one opened, as the card carries it to every composer on the chat.

let rev = 0;
const board = async (picked: HeldPick | undefined, account?: string): Promise<void> => {
    const card: AgentSummary = {
        id: `c-1`,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        attention: NO_ATTENTION,
        ...(picked === undefined ? {} : { picked }),
        ...(account === undefined ? {} : { account }),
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

// The card still says the pick before the one on its way; once answered, what it then says is the last word.
it.each([
    [`a pick on its way to the sandbox`, (chat: Conversation) => chat.selection.teller.telling],
    [`a pick moving a turn not yet sent`, (chat: Conversation) => chat.turn.moves.moving],
])(`leaves a composer alone while it holds %s`, async (_case, holding) => {
    const conversation = open();
    holding(conversation).value = true;
    await board({ agent: `codex`, harness: `native`, model: `gpt-6` });
    expect(standsAt(conversation)).toEqual({ provider: `claude`, model: `opus`, account: `home` });
    holding(conversation).value = false;
    await nextTick();
    expect(standsAt(conversation)).toMatchObject({ provider: `codex`, model: `gpt-6` });
});

it(`takes a spent hand pick down once the turn that ran on it has begun`, async () => {
    const conversation = open();
    await board({ agent: `claude`, harness: `native`, model: `opus`, account: `work` });
    await board(undefined);
    expect(conversation.selection.accountPicked.value).toBe(false);
});

// The board draws the account off the card, so the composer of the same chat stands on it too, no turn or session between.
it(`moves the composer with the account its card runs on, but not off a pin written since for the next turn`, async () => {
    const conversation = open();
    await board(undefined, `home`);
    await board(undefined, `work`);
    expect(standsAt(conversation)).toEqual({ provider: `claude`, model: `opus`, account: `work` });
    expect(conversation.selection.accountPicked.value).toBe(false);

    conversation.selection.apply({ kind: `set`, picks: { account: `spare` } });
    await board(undefined, `home`);
    expect(conversation.selection.account.value).toBe(`spare`);
});
