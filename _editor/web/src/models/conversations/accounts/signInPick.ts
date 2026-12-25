import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { t } from "@intentic/ui/i18n";
import { harnessForSignIn } from "../../providers/access";
import { mayRunOn, providerWithheld } from "../../providers/aiReach";
import { modelLabelFor } from "../../providers/providerCatalog";
import { modelOnKeySignIn } from "../endings/sameModelElsewhere";
import { rememberedHarnessFor, rememberedModelFor } from "../run/turnDefaults";
import type { Conversation } from "../session/conversation";
import { applyChoice } from "./paneModelPick";
import { runServing } from "./runServing";
import { loadProviderModels } from "./useChat-catalog";

/* WHO PAYS FOR A CHAT'S NEXT TURN, PICKED FROM A LIST OF ACCOUNTS THAT IS NOT THE PICKER'S (Usage left, beside the chat).
   The picker lists the accounts of the provider the chat is already on; Usage left lists every provider's, so a press
   there may move the provider as well, and with it the model and the loop. Both write the one selection and both mark the
   account it is on by one rule (runServing.ts), so the row marked in one is the row marked in the other. */

/** A credential a turn can run on: one account by name, or, naming none, the subscription the sandbox spreads turns over. */
export interface SignIn {
    readonly provider: AgentProvider;
    readonly account: string | undefined;
}

// What a pick reads of the chat, and the one thing it writes.
export type PickingChat = {
    readonly selection: Pick<Conversation["selection"], "account" | "apply" | "auto" | "harness" | "model" | "provider">;
    readonly turn: Pick<Conversation["turn"], "streaming" | "generating" | "unspent">;
    readonly box: Conversation["box"];
};

/**
 * The sign-in the chat is on, as the picker's own rows mark it (runServing.ts). Undefined where no account here can be named:
 * another sandbox's chat spends none of these, and on Auto the account is part of what the first message's reading picks.
 */
export const signInOn = ({ selection, box }: PickingChat): SignIn | undefined => {
    if (box.value !== undefined || selection.auto.value) {
        return undefined;
    }
    const provider = selection.provider.value;
    const { account } = runServing({ provider, harness: selection.harness.value, model: selection.model.value, account: selection.account.value });
    return { provider, account: account?.id };
};

// Where a pick of a sign-in lands: on the chat's own provider the model stays; across providers it is the one last picked
// there, as choosing the provider lands on, or the same model where the chat leaves a key for the sign-in it is filed under.
const landingOf = ({ selection }: PickingChat, { provider, account }: SignIn): { readonly names: boolean; readonly model: string; readonly harness: AgentHarness } => {
    const from = selection.provider.value;
    const crosses = provider !== from;
    return {
        // A model has to be named with it: another provider's, or the one that answers the question Auto was armed to ask.
        names: crosses || selection.auto.value,
        model: crosses ? (modelOnKeySignIn(from, provider, selection.model.value) ?? rememberedModelFor(provider)) : selection.model.value,
        harness: harnessForSignIn(provider, crosses ? rememberedHarnessFor(provider) : selection.harness.value, account),
    };
};

/** The model a pick of this sign-in moves the chat onto, by its name; undefined where the chat keeps the one it has. */
export const modelWith = (chat: PickingChat, signIn: SignIn): string | undefined => {
    const { names, model } = landingOf(chat, signIn);
    return names && model !== `` ? modelLabelFor(signIn.provider, model) : undefined;
};

/** Why a chat cannot move to this provider now: a live turn's session is retired by the move, so it waits for the turn, unless nothing of it was sent. */
export const providerLock = ({ selection, turn }: Pick<PickingChat, "selection" | "turn">, provider: AgentProvider): string | undefined =>
    turn.streaming.value && !turn.unspent.value && provider !== selection.provider.value ? t(`chat.chatModelPicker.otherProviderAfterTurn`) : undefined;

/**
 * Why this sign-in cannot be picked now, in words; undefined when it can. An account moves while a turn is parked on a
 * card and waits only while one is generating, as the selection itself has it (selectionReducer selectAccount); a sign-in
 * on another loop waits for the whole turn, as a provider does.
 */
export const signInLock = (chat: PickingChat, signIn: SignIn): string | undefined => {
    const { provider, account } = signIn;
    if (account === undefined ? providerWithheld(provider) : !mayRunOn(provider, account)) {
        return t(`common.access.short.notShared`);
    }
    if (chat.turn.unspent.value) {
        return undefined;
    }
    const { streaming, generating } = chat.turn;
    const relooped = streaming.value && landingOf(chat, signIn).harness !== chat.selection.harness.value;
    return providerLock(chat, provider) ?? (generating.value || relooped ? t(`chat.chatModelPicker.otherAccountAfterTurn`) : undefined);
};

/**
 * Puts the chat's next turn on this sign-in: a pick like the picker's own, or nothing where it is locked.
 * `loadModels` reads a provider's catalog, replaced only by a test.
 */
export const pickSignIn = async (
    chat: PickingChat,
    signIn: SignIn,
    loadModels: (provider: AgentProvider) => Promise<void> = loadProviderModels,
): Promise<void> => {
    const { provider, account } = signIn;
    // A provider nothing has read the catalog of yet has no model to name, and an unnamed one would be pinned as blank.
    if (landingOf(chat, signIn).model === ``) {
        await loadModels(provider);
    }
    if (signInLock(chat, signIn) !== undefined) {
        return;
    }
    const { names, model, harness } = landingOf(chat, signIn);
    if (names) {
        applyChoice(chat, { provider, model, label: modelLabelFor(provider, model), harness, ...(account === undefined ? {} : { account }) }, loadModels);
        return;
    }
    // The loop first, as a reader changing both by hand has to: the account belongs to it.
    if (harness !== chat.selection.harness.value) {
        chat.selection.apply({ kind: `selectHarness`, harness });
    }
    if (account !== undefined) {
        chat.selection.apply({ kind: `selectAccount`, account });
    }
};
