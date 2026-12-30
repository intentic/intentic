import { looksDrawn } from "@intentic/sandbox-contract/ids/conversation-ids";
import { maySendOn } from "../../../providers/access";
import type { TurnPick } from "../../run/turnDefaults";
import { Conversation } from "../conversation";
import type { Selection } from "../selectionReducer";

/* SEVERAL MODELS ON ONE NEW CHAT. Its first message starts one conversation per model picked, each on the same words and
   settings. The chat it is written in is the first of them, on its own selection as ever; each further one is held on it
   (Conversation.alsoOn) as the conversation it becomes, so what a pick is (provider, model, account, loop, effort, thinking,
   fast) is said by the one ComposerSelection, and a chat on one model carries nothing of this. No tab, card or storage
   knows of them before the send. */

/** The most conversations one message starts: each spends an allowance and takes a checkout. */
export const STARTS_MAX = 4;

/** What a model's row in the picker can do for the set: `sole` is the one model picked, `on` one of several. */
export type RowStart = `add` | `full` | `on` | `sole`;

/**
 * Whether this chat's first message may start more than one conversation: nothing was sent or booked here yet, each start
 * gets a checkout of its own, no workflow or loop is armed (those start agents of their own), and the chat is an ordinary
 * one, not one whose id says what it is about (the home chat, a fix, a message's).
 */
export const takesSeveral = (chat: Conversation): boolean =>
    chat.selection.autoOpen.value &&
    !chat.begun.value &&
    chat.isolated.value &&
    chat.workflowId.value === undefined &&
    chat.loopId.value === undefined &&
    looksDrawn(chat.conversationId);

const modelOf = ({ selection }: Conversation): string => `${selection.provider.value}:${selection.model.value}`;
const keyOf = (pick: TurnPick): string => `${pick.provider}:${pick.value}`;

/**
 * The conversations the chat's next message starts, the chat itself first. One entry per model, whoever put the chat on it
 * since (a role, a catalog that moved it): the same model twice would be two of the same answer.
 */
export const startsOf = (chat: Conversation): readonly Conversation[] => {
    if (chat.alsoOn.value.length === 0 || chat.selection.auto.value || !takesSeveral(chat)) {
        return [chat];
    }
    const seen = new Set<string>();
    return [chat, ...chat.alsoOn.value].filter((start) => {
        const model = modelOf(start);
        return seen.has(model) ? false : seen.add(model) !== undefined;
    });
};

/** The start on this model, if the set has one. */
export const startOn = (chat: Conversation, pick: TurnPick): Conversation | undefined =>
    chat.selection.auto.value ? undefined : startsOf(chat).find((start) => modelOf(start) === keyOf(pick));

/** What a press on a model's row adds to the set, takes out of it, or cannot do. */
export const rowStart = (chat: Conversation, pick: TurnPick): RowStart => {
    const starts = startsOf(chat);
    if (startOn(chat, pick) !== undefined) {
        return starts.length === 1 ? `sole` : `on`;
    }
    return starts.length >= STARTS_MAX ? `full` : `add`;
};

// Whether the chat is on a model it could start on: not on Auto, which picks one by reading the words, nor on one nobody
// signed in to. Naming a model for either answers that instead of adding to it.
const leads = ({ selection }: Conversation): boolean => !selection.auto.value && maySendOn(selection.provider.value, selection.harness.value);

/**
 * Adds a model to the set, on the first one's settings as a plain pick of it would leave them, and hands back the start: the
 * chat itself where it had no model to start on. Nothing picked here is what the next new chat starts on
 * (ComposerSelection.remembers). Undefined when it cannot be added.
 */
export const alsoStart = (chat: Conversation, pick: TurnPick): Conversation | undefined => {
    if (!takesSeveral(chat) || rowStart(chat, pick) !== `add`) {
        return undefined;
    }
    if (!leads(chat)) {
        chat.selection.apply({ kind: `wearModel`, pin: { provider: pick.provider, model: pick.value } });
        return chat;
    }
    const start = new Conversation();
    start.box.value = chat.box.value;
    start.selection.remembers = false;
    start.selection.apply({ kind: `adopt`, from: chat.selection.state.value });
    // A hand pick of the account goes with its provider, as it stays on a chat whose model alone changes.
    const { pickedAccount, provider } = chat.selection.state.value;
    const kept = pick.provider === provider ? pickedAccount : undefined;
    start.selection.apply(kept === undefined ? { kind: `selectModel`, pick } : { kind: `selectModel`, pick, account: kept });
    chat.alsoOn.value = [...startsOf(chat).slice(1), start];
    return start;
};

// Puts a start on another's picks, whole, remembering none of them.
const wear = ({ selection }: Conversation, picks: Selection): void => {
    const { provider, model, harness, effortPick, thinking, fast, account, pickedAccount } = picks;
    selection.apply({ kind: `wearModel`, pin: { provider, model, harness, effort: effortPick, thinking } });
    selection.apply({ kind: `set`, picks: { fast, account } });
    if (pickedAccount !== undefined) {
        selection.apply({ kind: `selectAccount`, account: pickedAccount });
    }
};

/** Takes one start out of the set. Taking out the chat's own model puts the chat on the next one's; the last one stays. */
export const dropStart = (chat: Conversation, start: Conversation): void => {
    const others = startsOf(chat).slice(1);
    if (start !== chat) {
        chat.alsoOn.value = others.filter((other) => other !== start);
        return;
    }
    const next = others[0];
    if (next !== undefined) {
        wear(chat, next.selection.state.value);
        chat.alsoOn.value = others.slice(1);
    }
};

/** Back to the one model the chat is on: what a plain pick, and a draft handed out again, leave. */
export const onlyStart = (chat: Conversation): void => {
    if (chat.alsoOn.value.length > 0) {
        chat.alsoOn.value = [];
    }
};

/** A plain pick of a model: the chat starts on that one alone, and the next new chat with it. */
export const startOnly = (chat: Conversation, pick: TurnPick): void => {
    onlyStart(chat);
    chat.selection.apply({ kind: `selectModel`, pick });
};

/**
 * Dresses a further start in what the chat's composer holds beside the model: where it runs and starts from, the role, the
 * project, the posture. Before the chat's own words leave, which spends some of it.
 */
export const dressAs = (start: Conversation, chat: Conversation): void => {
    const { actsAs, startIn, modePick } = chat.selection.state.value;
    start.title.value = chat.title.value;
    start.isolated.value = chat.isolated.value;
    start.runner.value = chat.runner.value;
    start.box.value = chat.box.value;
    start.nextWay.value = chat.nextWay.value;
    start.autoLandDraft.value = chat.autoLandDraft.value;
    start.privateDraft.value = chat.privateDraft.value;
    // A fork cut above its first message is a blank chat still, and what it starts from is the files of that moment.
    start.pendingForkOf.value = chat.pendingForkOf.value;
    start.pendingFreshOf.value = chat.pendingFreshOf.value;
    start.pendingFromBranch.value = chat.pendingFromBranch.value;
    start.selection.apply({ kind: `set`, picks: { actsAs, startIn, modePick } });
    // A conversation like any other from here: what is picked in it is its person's choice again.
    start.selection.remembers = true;
};

/** Holds a start whose words were turned away on the chat they were written in again, as it was before they went. */
export const holdAgain = (chat: Conversation, start: Conversation): void => {
    start.draft.value = ``;
    start.attachments.value = [];
    start.error.value = null;
    start.title.value = null;
    start.selection.remembers = false;
    chat.alsoOn.value = [...chat.alsoOn.value, start];
};
