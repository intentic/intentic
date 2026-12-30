import type { ChatRoute } from "@intentic/sandbox-contract/schemas/chat-route";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { mentionPaths } from "@intentic/sandbox-contract/text/mentions";
import { parsePinned } from "@intentic/sandbox-contract/models/model-pins";
import { t } from "@intentic/ui/i18n";
import { computed, ref, type Ref } from "vue";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import { useWornModel } from "../../../models/providers/useWornModel";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { useTier } from "../../../client/sandbox/useTier";
import { modelLabelFor } from "../../../models/providers/providerCatalog";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { startsOf } from "../../../models/conversations/session/picks/severalStarts";
import type { OpeningRead } from "../../../models/conversations/session/unsent/takeBack";

// What a new chat opens on — which role it belongs to, and which model it runs on — asked of the daemon once, on the
// message the user actually sent. ONE call for both questions: they are read from the same message at the same moment,
// and a chat that wants both must not pay twice. Which halves are asked for is per chat: the model while it is on Auto,
// the role while matching is on and nobody has pointed it anywhere by hand. Either can be the only one.
// Never on a draft: nothing about a half-typed message says it is finished, and reading one spends the owner's
// allowance on words they are still writing.
// The send waits for the answer, since both decide the very turn being sent; the wait is drawn while it runs (a
// spinning transcript notice, rewritten in place with the verdict and the model that gave it), because a model call
// the owner cannot see is a bill they cannot question.
// Asked once and never again: from the next turn both are ordinary picks the user owns, which is the whole bargain.
// State lives per conversation, persisted with the tab only as the `auto` flag itself.

// How long a send waits for the reading before going out on what the chat already had. Longer than the daemon's own
// deadline (chat-router.ts ROUTE_DEADLINE_MS), so a slow reading is given up by the side that can say why, not by this
// timer.
export const SEND_WAIT_MS = 7_000;
// Under this there is nothing to read for that half: a greeting is not a description of work, and fewer words still
// than that is not a message any role's line can be matched against.
const MODEL_MIN_CHARS = 4;
const ROLE_MIN_CHARS = 12;

// Which halves this reading is being paid for; both false means no call at all.
interface Want {
    readonly model: boolean;
    readonly role: boolean;
}

// What the answer actually moved, re-checked after the reading rather than assumed from it.
interface Worn {
    // The role put on by this reading; undefined when none was, for any reason.
    readonly role?: Role;
    // That role put a model of its setup's on, which outranks anything this reading chose.
    readonly carried: boolean;
    // The reading's own model pick was put on.
    readonly model: boolean;
}

interface RouteState {
    // When the reading in flight started, for the notice's ticking clock; undefined between readings.
    readonly since: Ref<number | undefined>;
    // Chat was pointed at a role (or at "Anyone") by hand: nothing is asked or applied again.
    readonly held: Ref<boolean>;
    // A model read the words of the last send, or may have: a reading dropped, or never answered, was already on its way.
    readonly read: Ref<boolean>;
    // The chat has had its one reading; a second message never buys another.
    asked: boolean;
}

const states = new WeakMap<Conversation, RouteState>();
const stateOf = (chat: Conversation): RouteState => {
    let state = states.get(chat);
    if (state === undefined) {
        state = { since: ref(undefined), held: ref(false), read: ref(false), asked: false };
        states.set(chat, state);
    }
    return state;
};

// The reading a notice row is spinning on, read by ChatMessageView through `noticeWait`. Undefined once it settles.
export const chatRouteWait = (chat: Conversation): { readonly since: number } | undefined => {
    const since = stateOf(chat).since.value;
    return since === undefined ? undefined : { since };
};

/** Whether a model read the words of the chat's last send before they went, whatever became of them after. */
export const chatRouteRead = (chat: Conversation): boolean => stateOf(chat).read.value;

export interface ChatRouting {
    // A manual pick at the role pill, including "Anyone": overrules routing for this chat.
    readonly byHand: () => void;
    // What a send waits for, or undefined for send-now. Capped at SEND_WAIT_MS, done once the chat is (or isn't) pointed;
    // dropped, it leaves the chat as it was, its one reading unspent. `editorContext` is the composer's own chip state,
    // which lives there rather than on the conversation.
    readonly beforeSend: (chat: Conversation, text: string, editorContext: boolean) => OpeningRead | undefined;
    // Whether these words would be read before they go, which needs the sandbox there. Asks nothing.
    readonly reads: (chat: Conversation, text: string) => boolean;
}

// Paths the daemon can weigh the work against and match a role on: uploads first, then @-mentions, deduped.
const pathsOf = (chat: Conversation, text: string): string[] => {
    const uploaded = chat.attachments.value.map((file) => file.path);
    return [...uploaded, ...mentionPaths(text).filter((path) => !uploaded.includes(path))];
};

// What the reading cost, named: the model that answered, or nothing at all when none was reached.
const spent = (route: ChatRoute): string => {
    const choice = route.judge === undefined ? undefined : parsePinned(route.judge);
    return choice === undefined ? `` : ` ${t(`chat.chatRoute.readBy`, { model: modelLabelFor(choice.provider, choice.model) })}`;
};

const nameOf = (role: Role): string => role.label ?? role.id;

// Said whether or not a role was named, since the call was paid for either way, and whether or not it was put on,
// since a chat pointed somewhere by hand while the reading ran is a thing the record should show.
const roleClause = (route: ChatRoute, worn: Worn, matched: Role | undefined): readonly string[] => {
    const verdict = route.role;
    if (verdict === undefined) {
        return [];
    }
    if (worn.role !== undefined) {
        return [t(`chat.chatRoute.actingAs`, { name: nameOf(worn.role) }), verdict.reason];
    }
    return matched === undefined
        ? [t(`chat.chatRoute.noRoleMatched`), verdict.reason]
        : [t(`chat.chatRoute.matchedButHeld`, { name: nameOf(matched) })];
};

// A role on a model setup has already answered which model this chat runs on; the reading's pick stands
// down rather than overruling it, and the line says so instead of naming a model nothing is running.
const modelClause = (route: ChatRoute, worn: Worn): readonly string[] => {
    const verdict = route.model;
    if (verdict === undefined) {
        return [];
    }
    if (worn.carried && worn.role !== undefined) {
        return [t(`chat.chatRoute.roleBringsModel`, { name: nameOf(worn.role) })];
    }
    return worn.model ? [verdict.reason, t(`chat.chatRoute.staysOnIt`)] : [verdict.reason];
};

// Nothing came back inside the wait: each half says what the chat keeps instead.
const timedOut = (want: Want): string => {
    if (want.model && want.role) {
        return t(`chat.chatRoute.timedOutBoth`);
    }
    return want.model ? t(`chat.chatRoute.timedOutModel`) : t(`chat.chatRoute.timedOutRole`);
};

const verdictLine = (route: ChatRoute | undefined, want: Want, worn: Worn, matched: Role | undefined): string =>
    route === undefined ? timedOut(want) : `${[...roleClause(route, worn, matched), ...modelClause(route, worn)].join(` `)}${spent(route)}`;

// What the row says while the call is out: the halves it is paying for, named, since this is the bill the owner sees.
const noticeText = (want: Want): string => {
    if (want.model && want.role) {
        return t(`chat.chatRoute.readingBoth`);
    }
    return want.model ? t(`chat.chatRoute.readingModel`) : t(`chat.chatRoute.readingRole`);
};

// A chat nothing has run in yet: the only state either question can be asked in, and the one the answers are free to
// decide anything from.
const fresh = (chat: Conversation, state: RouteState): boolean =>
    !state.asked && chat.box.value === undefined && !chat.begun.value;

// Which halves this message is worth asking about. Each is a fact about the chat, not about the sandbox's settings:
// one already pointed at a model or a role by hand has nothing left to ask about it.
const wanted = (chat: Conversation, state: RouteState, text: string, roleOn: boolean): Want => {
    const open = fresh(chat, state);
    return {
        model: open && chat.selection.auto.value && text.length >= MODEL_MIN_CHARS,
        role: open && roleOn && !state.held.value && chat.selection.actsAs.value === undefined && text.length >= ROLE_MIN_CHARS,
    };
};

// The role this reading may actually put on: the one it named, unless a hand pointed the chat somewhere while the
// reading ran.
const takeable = (chat: Conversation, matched: Role | undefined): Role | undefined =>
    matched !== undefined && !stateOf(chat).held.value && chat.selection.actsAs.value === undefined ? matched : undefined;

// The reading's own model, worn as a pick the user owns from here on.
const wearPick = (chat: Conversation, pick: NonNullable<NonNullable<ChatRoute["model"]>["pick"]>): void => {
    chat.selection.apply({
        kind: `wearModel`,
        pin: { provider: pick.provider, model: pick.model, ...(pick.effort === undefined ? {} : { effort: pick.effort }) },
    });
    // After wearModel, never before: pointing at a provider re-scopes the account to that provider's own remembered
    // one, which would throw away the account the judge just named.
    if (pick.account !== undefined) {
        chat.selection.apply({ kind: `set`, picks: { account: pick.account } });
    }
    // Marks the one turn the judge decided, so the ledger can be asked later whether the choice held.
    chat.selection.apply({ kind: `set`, picks: { autoPicked: true } });
};

export const useChatRoute = (conversation: () => Conversation): ChatRouting => {
    const { settings } = useSandboxSettings();
    const { roles } = useRoles();
    const { wearModelOf } = useWornModel();
    const { isGuest } = useTier();
    // Off until settings load, so no call fires on a guess about a setting the owner may have turned off. With no
    // roles there is nothing to route onto, and the question is skipped rather than answered `none`. A guest is never
    // routed: its chat wears one of its own roles from the start, and the daemon refuses it the reading anyway.
    const roleOn = computed(() => settings.value?.roleRouting === true && roles.value.length > 0 && !isGuest.value);

    const cardOf = (id: string | undefined): Role | undefined => (id === undefined ? undefined : roles.value.find((role) => role.id === id));

    const byHand = (): void => {
        stateOf(conversation()).held.value = true;
    };

    // A failed call reads as no answer rather than an error: the chat keeps what it had and says so.
    const ask = (chat: Conversation, text: string, want: Want, editorContext: boolean, signal: AbortSignal): Promise<ChatRoute | undefined> =>
        sandboxRpc.agent
            .routeChat(
                {
                    prompt: text,
                    paths: pathsOf(chat, text),
                    editorContext,
                    planMode: chat.selection.modePick.value === `plan`,
                    model: want.model,
                    role: want.role,
                },
                { signal },
            )
            .catch((): ChatRoute | undefined => undefined);

    // Puts the role on and its model with it, through the same `actsAs` ref the pill writes, so a routed role and
    // a picked one look identical everywhere that reads it. Alone where the message starts several models picked by hand.
    const wearRole = (chat: Conversation, role: Role, several: boolean): boolean => {
        chat.selection.apply({ kind: `set`, picks: { actsAs: role.id } });
        return !several && wearModelOf(chat.selection, role);
    };

    // Applies what came back, re-checking each half against the chat as it is NOW: the pill and the picker may have
    // been used by hand while the reading ran, and a hand is the last word.
    const apply = (chat: Conversation, route: ChatRoute | undefined, matched: Role | undefined, several: boolean): Worn => {
        const role = takeable(chat, matched);
        const carried = role !== undefined && wearRole(chat, role, several);
        const pick = route?.model?.pick;
        // `carried` first: a role's setup outranks a model chosen for a chat that had no role yet.
        const model = pick !== undefined && !carried && chat.selection.auto.value;
        if (model) {
            wearPick(chat, pick);
        }
        return { ...(role === undefined ? {} : { role }), carried, model };
    };

    const reads = (chat: Conversation, text: string): boolean => {
        const want = wanted(chat, stateOf(chat), text.trim(), roleOn.value);
        return want.model || want.role;
    };

    const beforeSend = (chat: Conversation, text: string, editorContext: boolean): OpeningRead | undefined => {
        const state = stateOf(chat);
        const trimmed = text.trim();
        const want = wanted(chat, state, trimmed, roleOn.value);
        state.read.value = want.model || want.role;
        if (!want.model && !want.role) {
            // Auto armed on a chat nothing will read disarms instead of leaving a question standing that nothing will
            // ever answer.
            if (chat.selection.auto.value) {
                chat.selection.apply({ kind: `setAuto`, auto: false });
            }
            return undefined;
        }
        // Read before the notice below, which is this chat's first row.
        const several = startsOf(chat).length > 1;
        state.asked = true;
        state.since.value = Date.now();
        const dropping = new AbortController();
        // This window's send, still deciding what it runs on: a wait no other window can see the end of.
        const noticeId = chat.transcript.notice(noticeText(want), `upcoming`, { noticeWait: `chatRoute` });
        const wait = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), SEND_WAIT_MS));
        const done = Promise.race([ask(chat, trimmed, want, editorContext, dropping.signal), wait]).then((route) => {
            if (dropping.signal.aborted) {
                return;
            }
            state.since.value = undefined;
            state.read.value = route === undefined || route.judge !== undefined;
            const matched = cardOf(route?.role?.id);
            const worn = apply(chat, route, matched, several);
            // Auto is spent either way, but only where it was armed: it asked its one question, and what runs now is a
            // pick like any other.
            if (want.model) {
                chat.selection.apply({ kind: `setAuto`, auto: false });
            }
            chat.transcript.rewordNotice(noticeId, verdictLine(route, want, worn, matched), { noticeWait: undefined }, `happened`);
        });
        const drop = (): void => {
            dropping.abort();
            state.since.value = undefined;
            state.asked = false;
            chat.transcript.dropLocal(noticeId);
        };
        return { done, drop };
    };

    return { byHand, reads, beforeSend };
};
