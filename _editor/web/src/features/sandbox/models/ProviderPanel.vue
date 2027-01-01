<script setup lang="ts">
import { isKeyOnlyProvider, keyBeside } from "@intentic/sandbox-contract/models/key-providers";
import { providerTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AccountState, TranslatorAccount } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { type KeyedProvider, KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { loopDoors, loopLabel, loopOf, providerLabel, termsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { mintedVariants, providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { HubTarget } from "@intentic/sandbox-contract/schemas/connection-hub";
import { Button, ContextMenu, foldRows, Icon, menuGroups, Notice, type NoticeModel, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, onUnmounted, ref, useTemplateRef, watch } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useTier } from "../../../client/sandbox/useTier";
import { accountsOutdated } from "../../../models/providers/accountsOutdated";
import { translatorAccounts } from "../../../models/providers/providerAccounts";
import { accountsOf, subscriptionOnly } from "../../../models/conversations/accounts/useChat-accounts";
import { offeredLoops } from "../../../models/providers/offeredLoops";
import { useChat } from "../../../models/conversations/run/useChat";
import { hasSignIn } from "../../../models/providers/access";
import { accountTarget, accountWant, saveLabel } from "../../../models/hub/connectionHub";
import { useConnectionHub } from "../../../models/hub/useConnectionHub";
import { keysBeside } from "../../../models/providers/providerCatalog";
import { type AccountFacts, accountFacts, accountState, routedAccountFacts } from "../../../models/providers/usage/usageStatus";
import { type AccountHeadroom, accountHeadroom } from "../../../models/providers/capacity/heardRunOut";
import HubTakeOffer from "../../../parts/sandbox/HubTakeOffer.vue";
import SandboxOutdatedNotice from "../../../parts/sandbox/SandboxOutdatedNotice.vue";
import ConnectionRow from "./rows/ConnectionRow.vue";
import EstatePicker from "../secrets/EstatePicker.vue";
import ApiKeyForm from "./keys/ApiKeyForm.vue";
import ProviderKeys from "./keys/ProviderKeys.vue";
import AccessAsk from "../../../components/access/AccessAsk.vue";
import type { SignInFailureKind } from "../../../models/conversations/run/signInOutcome";
import ConnectAttempt from "./ConnectAttempt.vue";
import ConnectLanded from "./ConnectLanded.vue";
import ConnectPreflight from "./ConnectPreflight.vue";
import HeightGlide from "./HeightGlide.vue";
import { forbidsSignIn, freeKeyBeside, type LandedCard } from "./providerGrid";
import { type AccountStatus, accountStatus } from "./status/accountStatus";
import AccountWhyCard from "./status/AccountWhyCard.vue";
import { menuUnder } from "./rows/menuUnder";
import RowMore from "./rows/RowMore.vue";
import { useAccountVerification } from "./useAccountVerification";
import type { VerificationPhase } from "./verifications";
import VerifyPress from "./VerifyPress.vue";
import {
    type AccountReader,
    ambiguousLabels,
    type ConnectWay,
    connectorNote,
    connectWays,
    identityNote,
    mayChangeAccount,
    rowNote,
    usageLine,
} from "./accountRows";

// ONE PROVIDER, opened from its tile in Sandbox ▸ Models' grid: everything about it in one card. Its accounts (who each
// one signs in as, what it is spending, what it needs, drop one), the two buttons that add to it, an account and an API key,
// and the sign-in or the key's form itself while it is open, at the top of the list where its button was pressed. There is
// no other door to a provider's sign-in on the page: the grid picks the provider, this panel connects it.
//
// Empty, the card is the explanation and the Connect button with a key as the alternative beside it, as an empty role list
// is its own Add button; once it holds one, adding moves to the group's header, where every list in the app keeps its "add
// one". The same two presses in the same two places under every provider that has them.
// 2026-12-29: a key was a line of small print with a small glyph at the foot of the list, which read as a footnote to it.
//
// Two mechanisms draw the same: a provider's own account (Claude, Cursor, Grok's xAI, the minted ones) and a subscription
// held by the bundled translator (ChatGPT, Kimi, Google, Grok under Claude Code). Which one is behind a row is the
// sandbox's business, not the reader's.

const t = useT();

const {
    provider,
    attempt,
    finishing = false,
    otherLive,
    busy = false,
    landed,
    found = false,
    notice,
    chatLabel,
} = defineProps<{
    provider: AgentProvider;
    // This provider's sign-in, when one is starting, waiting on the reader, or just failed (and how it failed).
    attempt?: {
        readonly phase: `starting` | `live` | `failed`;
        readonly kind?: `native` | `routed`;
        readonly problem?: string;
        readonly failure?: SignInFailureKind;
    };
    finishing?: boolean;
    // Another provider's sign-in still waiting: starting one here replaces it, which the panel says before the press.
    otherLive?: AgentProvider;
    // A sign-in is on its way to the sandbox: no second press until it answers.
    busy?: boolean;
    // What just connected here: what it is, where it went, who signed in (ConnectLanded.vue).
    landed?: LandedCard | undefined;
    // The desktop app found this provider signed in on this computer.
    found?: boolean;
    // Something an account write here was refused for (a disconnect).
    notice?: NoticeModel;
    // The words on the press after a sign-in lands, which go to a chat: where that chat is depends on where this page is shown.
    chatLabel?: string;
}>();
// The page owns every sign-in, so there is one at a time; this panel only says which kind it wants and, for a provider
// sold under several plans, which plan.
const emit = defineEmits<{
    connect: [request: { via: `native` | `routed`; variant?: string; loginHint?: string }];
    cancel: [];
    retry: [];
    dismiss: [];
    chat: [];
    show: [provider: AgentProvider];
    dismissNotice: [];
    // An API key added beside the sign-in became this endpoint, named for its vendor.
    keyAdded: [endpoint: AgentProvider, label: string];
}>();

const spec = computed(() => providerSpec(provider));
// The vendor's own note where its terms forbid the one way its sign-in is used here.
const forbidden = computed(() => (forbidsSignIn(provider) ? termsOf(provider, `native`)?.note : undefined));
const signingInHere = computed(() => attempt !== undefined && attempt.phase !== `failed`);

const attemptBlock = useTemplateRef<InstanceType<typeof ConnectAttempt>>(`attemptBlock`);
defineExpose({ reveal: () => attemptBlock.value?.reveal() });

const { disconnecting, accountUsage, usageLoaded, renameAccount, disconnect, disconnectTranslator, translatorKey } = useChat();

// The provider as the translator keys it, where it holds subscriptions there at all; parsed once, so every routed read
// below names a provider the translator knows rather than asserting one.
const keyed = computed<KeyedProvider | undefined>(() => {
    const parsed = KeyedProviderSchema.safeParse(provider);
    return parsed.success && providerSpec(provider)?.auth.kind === `translator` ? parsed.data : undefined;
});
const routed = computed(() => keyed.value !== undefined);
/* Codex, Kimi and Gemini own no native account: the subscription row IS their connection. */
const hasNative = computed(() => hasSignIn(provider) && !subscriptionOnly(provider));
const nativeAccounts = computed(() => (hasNative.value ? accountsOf(provider) : []));
const routedAccounts = computed(() => (keyed.value === undefined ? [] : (translatorAccounts.value[keyed.value] ?? [])));

// Which plan to sign in to, for a provider sold under several whose keys are not interchangeable (Z.ai, BigModel).
const estate = ref<string | undefined>(undefined);
// Asked only of a reader who may sign in to one.
const offersEstates = computed(() => mayStart.value.native && (mintedVariants(provider)?.length ?? 0) > 1);
// The loop that holds this provider's one default sign-in at its own door (Grok's xAI account, held by OpenCode), if any.
const ownSignInLoop = computed(() => providerTraits(provider)?.ownSignInLoop);
// The loops this provider's own door signs in with a program of their own (Grok Build, Kimi CLI), each a separate sign-in
// from the provider's default one; a row says which by its variant. Only those this sandbox's daemon runs: an older one
// has no door to sign them in through.
const doors = computed(() => loopDoors(provider).filter((door) => offeredLoops(provider).includes(door.loop)));
const doorOf = (account: Pick<OauthAccount, `variant`>) => doors.value.find((door) => door.door === account.variant);
// Whether the provider's own door holds a default sign-in beside its loop doors: every native provider's, and Grok's
// xAI account (OpenCode's); Kimi's default credential is the translator's subscription, its own door only its CLI's.
const hasDefaultNative = computed(() => hasNative.value && (ownSignInLoop.value !== undefined || spec.value?.auth.kind !== `translator`));
// Grok holds a single default account (OpenCode owns the xAI credential); its "add another" goes once it is linked.
const canAddDefault = computed(() => ownSignInLoop.value === undefined || nativeAccounts.value.every((account) => doorOf(account) !== undefined));

// Who is reading, as far as changing an account goes (accountRows.ts): Full access changes every row, someone given AI
// accounts of their own only the ones they connected, and anyone else none. Below Full access the rest of the list is
// still read, so a person sees what the sandbox runs on, with no press on a row the sandbox would refuse them.
const { canShip } = useTier();
const { can, holds } = useAccess();
const { user } = useAuth();
const reader = computed<AccountReader>(() => ({ full: canShip.value, ownAccounts: holds(`ownAccounts`), email: user.value?.email }));
// The ways in the reader may start: a subscription the translator holds is Full access's alone.
const mayStart = computed(() => ({
    native: canShip.value || can(`accounts.start`, { provider }),
    routed: canShip.value || can(`translator.connect`, { provider }),
}));

// No two rows may read the same; distinguished in order: the identity the provider reports, the name (renamable in
// place), and failing both, when it was connected. Grok is exempt from renaming: OpenCode owns its one account.
const renameOf = (account: OauthAccount): ((label: string) => Promise<void>) | undefined =>
    ownSignInLoop.value !== undefined && doorOf(account) === undefined ? undefined : (label: string) => renameAccount(account.id, label, provider);

// Which loop a row's sign-in serves, said where the provider holds sign-ins for more than one: a loop door's own, or
// the default one's loop beside them.
const loopNote = (account: OauthAccount): string | undefined => {
    if (doors.value.length === 0) {
        return undefined;
    }
    const door = doorOf(account);
    return t(`sandbox.aiAccountSection.viaLoop`, { loop: loopLabel(provider, door?.loop ?? loopOf(provider, `native`)) });
};

const ambiguous = computed(() => ambiguousLabels(nativeAccounts.value));

// The connections hub (models/hub): a provider whose account is a key that does not rotate (Cursor, Devin, Z.ai,
// Meta) keeps one on the owner's computer for their other sandboxes, and an empty card takes one saved there instead of
// signing in. Every other provider is signed in to on each sandbox, and reads nothing of the hub.
const hubWant = computed(() => accountWant(provider));
const hub = useConnectionHub(() => hubWant.value !== undefined);
const hubTargets = computed(() => nativeAccounts.value.flatMap((account) => accountTarget(provider, account.id) ?? []));
const hubFailure = computed(() => hub.saveFailure(hubTargets.value));

interface AccountRow<T> {
    account: T;
    headroom: AccountHeadroom | undefined;
    state: AccountState;
    exhausted: boolean;
}

// Decorates and sorts in one pass: rows a person has to act on first (they are why a reader opens this), then active,
// then spent; an account with no reading counts as active (unknown is not exhausted). Order within each group is the
// daemon's. `kept` holds a row among the first past what put it there, so one fixed here says so where it was fixed.
const rowsOf = <T,>(accounts: readonly T[], factsOf: (account: T) => AccountFacts, kept: (account: T) => boolean = () => false): AccountRow<T>[] => {
    const attention: AccountRow<T>[] = [];
    const active: AccountRow<T>[] = [];
    const spent: AccountRow<T>[] = [];
    for (const account of accounts) {
        const facts = factsOf(account);
        const state = accountState(provider, facts);
        const waiting = state.kind === `spent` || (state.kind === `blocked` && state.fix === `wait`);
        // No room is drawn on an account its owner has yet to verify: the provider goes on naming full pools for one it
        // refuses every turn, and a full green meter said the opposite of the line beside it.
        const headroom = verifyUrl(state) === undefined ? accountHeadroom(provider, facts.account) : undefined;
        const row = { account, headroom, state, exhausted: waiting };
        (kept(account) ? attention : waiting ? spent : state.kind === `blocked` ? attention : active).push(row);
    }
    return [...attention, ...active, ...spent];
};

// The row's dot by who can fix it: the person here (`reauth`), or somebody this sandbox cannot reach (`blocked`).
const connectionState = (state: AccountState): `connected` | `reauth` | `blocked` =>
    state.kind !== `blocked` || state.fix === `wait` ? `connected` : state.fix === `admin` ? `blocked` : `reauth`;

const verifyUrl = (state: AccountState): string | undefined => (state.kind === `blocked` && state.fix === `verify` ? state.url : undefined);

const needsReconnect = (state: AccountState): boolean => state.kind === `blocked` && state.fix === `reconnect`;

interface AccountView {
    readonly key: string;
    readonly title: string;
    readonly note: string | undefined;
    // Its status in one line, and the card behind it (status/accountStatus.ts).
    readonly status: AccountStatus | undefined;
    readonly state: AccountState;
    readonly headroom: AccountHeadroom | undefined;
    readonly exhausted: boolean;
    readonly activity: string | undefined;
    readonly rename: ((label: string) => Promise<void>) | undefined;
    // The provider's page for its owner, and how far that is; only a subscription is ever asked for one.
    readonly verify?: { readonly url: string; readonly open: () => void } | undefined;
    readonly verification?: VerificationPhase | undefined;
    // Signing in again replaces this credential in place; a verified routed account needs that fresh OAuth grant too.
    readonly reconnect: boolean;
    // Google uses this to reauthenticate the account whose Verify link was pressed, not the browser's default account.
    readonly loginHint?: string | undefined;
    // The loop door a native row signs in through, which its Reconnect asks for again.
    readonly variant?: string | undefined;
    readonly busy: string;
    // Absent where the reader may not take it off: an account somebody else connected.
    readonly disconnect: (() => void) | undefined;
    // Where it can be kept on the owner's computer, for an account that travels; its note says so while a save is on its way.
    readonly save?: { readonly target: HubTarget; readonly machines: readonly string[] } | undefined;
    readonly noteBusy?: boolean | undefined;
}

// What a native row offers the reader: renamed, signed in again and disconnected here by whoever may change it
// (accountRows.ts `mayChangeAccount`).
type NativePresses = Pick<AccountView, `rename` | `reconnect` | `disconnect`>;
const nativePresses = (account: OauthAccount, state: AccountState): NativePresses => {
    const changes = mayChangeAccount(account, reader.value);
    return {
        rename: changes ? renameOf(account) : undefined,
        reconnect: changes && needsReconnect(state) && (doorOf(account) !== undefined || canAddDefault.value),
        disconnect: changes ? () => void disconnect(account.id, provider) : undefined,
    };
};

const nativeView = ({ account, headroom, exhausted, state }: AccountRow<OauthAccount>): AccountView => {
    // Who connected it comes last, except for a reader who changes only their own accounts, for whom it is the reason
    // this row's buttons differ from its neighbours', so it comes first.
    const connector = connectorNote(account.connectedBy, reader.value.email);
    const target = accountTarget(provider, account.id);
    const onHub = target === undefined ? undefined : hub.rowOf(target);
    const presses = nativePresses(account, state);
    const note = [
        reader.value.full ? undefined : connector,
        loopNote(account),
        identityNote(account, ambiguous.value),
        onHub?.note,
        reader.value.full ? connector : undefined,
    ];
    return {
        key: account.id,
        title: account.label,
        note: rowNote(note),
        status: accountStatus({
            provider,
            name: providerLabel(provider),
            state,
            account,
            signedOut: account.needsReauth === true && account.detail === undefined,
            presses: { verify: false, reconnect: presses.reconnect },
        }),
        state,
        headroom,
        exhausted,
        // Per-account spend, in the meter's card rather than on the row; withheld entirely until usage has loaded.
        activity: needsReconnect(state) || !usageLoaded.value ? undefined : usageLine(accountUsage.value[account.id]),
        ...presses,
        variant: doorOf(account)?.door,
        busy: account.id,
        save: target === undefined || onHub === undefined || onHub.saveTo.length === 0 ? undefined : { target, machines: onHub.saveTo },
        noteBusy: onHub?.busy,
    };
};
// What a row offers beside the one thing it needs: kept on the owner's computer for their other sandboxes, a press for
// each computer that can take it (behind one row once there are several), and taken off here.
const moreOf = (row: AccountView): MenuItem[] => {
    const { save, disconnect: takeOff } = row;
    const machines = save?.machines ?? [];
    return menuGroups(
        foldRows(
            { label: saveLabel(machines), icon: `desktop` },
            machines.map((machine) => ({
                label: machines.length > 1 ? machine : saveLabel([machine]),
                icon: `desktop`,
                disabled: row.noteBusy === true,
                command: () => void hub.save(save!.target, machine),
            })),
        ),
        takeOff === undefined ? [] : [{ label: t(`ui.action.disconnect`), icon: `sign-out`, danger: true, command: takeOff }],
    );
};
const nativeViews = computed<readonly AccountView[]>(() => rowsOf(nativeAccounts.value, accountFacts).map(nativeView));

// A subscription is held by the translator, which only Full access signs in to or out of.
const routedChanges = computed(() => canShip.value || can(`translator.disconnect`, { provider }));
// Its verification, each account's own (verifications.ts): any number of them are under way at once.
const verifications = useAccountVerification();
const verificationOf = (name: string): VerificationPhase | undefined =>
    keyed.value === undefined ? undefined : verifications.value.phaseOf({ provider: keyed.value, name });
// What has been said of the finished ones was said to the reader who is leaving; those still waited on are followed on.
onUnmounted(() => {
    if (keyed.value !== undefined) {
        verifications.value.forgetFinished(keyed.value);
    }
});

// A subscription is named by whoever signs in to it (the translator's label is that email). Only a provider that can hold
// both kinds side by side (Grok, Kimi) says which kind this is.
const routedView = (held: KeyedProvider, { account, headroom, exhausted, state }: AccountRow<TranslatorAccount>): AccountView => {
    const { name, label } = account;
    const url = routedChanges.value ? verifyUrl(state) : undefined;
    const verification = verificationOf(name);
    const reconnect = verification !== undefined && mayStart.value.routed;
    return {
        key: `${provider}:${name}`,
        title: label,
        note: hasNative.value ? t(`sandbox.aiAccountSection.viaClaudeCode`) : undefined,
        status: accountStatus({
            provider,
            name: providerLabel(provider),
            state,
            account: { id: name, label },
            signedOut: false,
            verification,
            presses: { verify: url !== undefined, reconnect },
        }),
        state,
        headroom,
        exhausted,
        activity: undefined,
        rename: undefined,
        verify: url === undefined ? undefined : { url, open: () => verifications.value.opened({ provider: held, name }) },
        verification,
        reconnect,
        loginHint: label,
        busy: translatorKey(provider, name),
        disconnect: routedChanges.value ? () => void disconnectTranslator(held, name) : undefined,
    };
};
const routedViews = computed<readonly AccountView[]>(() => {
    const held = keyed.value;
    return held === undefined
        ? []
        : rowsOf(routedAccounts.value, routedAccountFacts, ({ name }) => verificationOf(name) !== undefined).map((row) => routedView(held, row));
});

// Collapses beyond COLLAPSE_THRESHOLD rows, so a provider holding thirty accounts does not run a screen down. Never one
// waiting on this reader: what is folded away is only what needs nothing of them.
const COLLAPSE_THRESHOLD = 5;
const VISIBLE_WHEN_COLLAPSED = 3;
const expanded = ref(false);
const rows = computed(() => [
    ...nativeViews.value.map((row) => ({ ...row, via: `native` as const })),
    ...routedViews.value.map((row) => ({ ...row, via: `routed` as const })),
]);
// A vendor's API key is a connection here too (ProviderKeys), so a card holding only a key is not an empty one.
const holdsAny = computed(() => rows.value.length > 0 || keysBeside(provider).length > 0);
const waitsOnReader = (row: AccountView): boolean => row.verify !== undefined || row.verification !== undefined || row.reconnect;
const foldedRows = computed(() => rows.value.filter((row, index) => index < VISIBLE_WHEN_COLLAPSED || waitsOnReader(row)));
const shouldCollapse = computed(() => rows.value.length > COLLAPSE_THRESHOLD && foldedRows.value.length < rows.value.length);
const shownRows = computed(() => (shouldCollapse.value && !expanded.value ? foldedRows.value : rows.value));

const providerName = computed(() => spec.value?.accountLabel ?? keyBeside(provider)?.label ?? provider);

// What each way in is called, where a provider has several (accountRows.ts `connectWays`): Grok's three (its own xAI
// account, Grok Build's sign-in, a SuperGrok subscription under Claude Code) and Kimi's two (Kimi CLI's sign-in, the
// subscription).
const ROUTED_NAME = computed(
    () =>
        ({
            codex: t(`sandbox.aiAccountSection.chatgptSubscription`),
            grok: t(`sandbox.aiAccountSection.underClaudeCode`),
            kimi: t(`sandbox.aiAccountSection.kimiCodeSubscription`),
            gemini: t(`sandbox.aiAccountSection.googleAccount`),
        }) satisfies Record<KeyedProvider, string>,
);
const ways = computed(() =>
    connectWays({
        native: hasDefaultNative.value
            ? {
                  // Beside a loop's own sign-in, the default one says which loop it serves too (Grok's: OpenCode).
                  name:
                      doors.value.length === 0
                          ? t(`sandbox.aiAccountSection.account`, { managedLabel: providerName.value })
                          : t(`sandbox.aiAccountSection.accountViaLoop`, {
                                managedLabel: providerName.value,
                                loop: loopLabel(provider, loopOf(provider, `native`)),
                            }),
                  addable: canAddDefault.value,
              }
            : undefined,
        doors: hasNative.value
            ? doors.value.map((door) => ({
                  door: door.door,
                  name: t(`sandbox.aiAccountSection.loopSignIn`, { loop: loopLabel(provider, door.loop) }),
              }))
            : [],
        routed: keyed.value === undefined ? undefined : ROUTED_NAME.value[keyed.value],
        may: mayStart.value,
    }),
);
// Several ways are one Add account that asks which, and on an empty card the default one with the rest beside it.
const waysMenu = useTemplateRef<InstanceType<typeof ContextMenu>>(`waysMenu`);
const wayItems = ref<MenuItem[]>([]);
const chooseWay = (from: readonly ConnectWay[], event: Event): void => {
    wayItems.value = from.map((way) => ({ label: way.name, icon: `sign-in`, command: () => ask(way.via, way.variant) }));
    waysMenu.value?.show(menuUnder(event));
};
const mainWay = computed(() => ways.value[0]);
const otherWays = computed(() => ways.value.slice(1));
const addAccount = (event: Event): void => {
    const [only] = ways.value;
    if (ways.value.length === 1 && only !== undefined) {
        ask(only.via, only.variant);
        return;
    }
    chooseWay(ways.value, event);
};

// A vendor's API key, the other way to pay for the same models: Full access's to add, and not over a sign-in under way.
// A vendor with no sign-in opens on its first key's form, since that is its whole setup.
const offersKey = computed(() => canShip.value && !signingInHere.value && keyBeside(provider) !== undefined);
const firstKey = computed(() => isKeyOnlyProvider(provider) && !holdsAny.value);
const keyAsked = ref(false);
const freeKey = computed(() => (offersKey.value ? freeKeyBeside(provider) : undefined));
const keyForm = computed(() => offersKey.value && (keyAsked.value || firstKey.value));
// A sign-in started from anywhere takes the form's place.
watch(signingInHere, (now) => {
    if (now) {
        keyAsked.value = false;
    }
});
const keyAdded = (endpoint: AgentProvider, label: string): void => {
    keyAsked.value = false;
    emit(`keyAdded`, endpoint, label);
};

// What the empty card says to a reader who may not connect this one: who can.
const emptyLine = computed(() => t(`connect.providerPanel.emptyFullAccess`));

// A loop door's way names its own variant; the default native way names the estate, where the provider sells several.
const ask = (via: `native` | `routed`, variant?: string, loginHint?: string): void => {
    const request: { via: `native` | `routed`; variant?: string; loginHint?: string } =
        variant !== undefined ? { via, variant } : via === `native` && offersEstates.value ? { via, variant: estate.value } : { via };
    if (loginHint !== undefined) {
        request.loginHint = loginHint;
    }
    emit(`connect`, request);
};
const otherName = computed(() => (otherLive === undefined ? `` : (providerSpec(otherLive)?.accountLabel ?? otherLive)));
</script>

<template>
    <RowGroup :label="providerName">
        <!-- Adding one more is the list's own action, where every list keeps it; with nothing in the list, the card says it. -->
        <template v-if="holdsAny && !signingInHere && (ways.length > 0 || offersKey)" #actions>
            <Button
                v-if="ways.length > 0"
                size="small"
                tier="boring"
                :label="t(`connect.providerPanel.addAccount`)"
                :disabled="busy"
                :aria-haspopup="ways.length > 1 ? `menu` : undefined"
                @click="addAccount"
            >
                <template #icon><Icon name="plus" /></template>
            </Button>
            <Button
                v-if="offersKey"
                size="small"
                tier="boring"
                :label="t(`connect.providerPanel.addKey`)"
                :disabled="keyAsked"
                @click="keyAsked = true"
            >
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>

        <!-- The sign-in takes the place of the press that started it, first under the header, its own button (Open Google)
             right below where Add stood: at the foot of the list it opened a screen away from the press, after every row.
             What it connected then takes the sign-in's place, as the list's first row with the one next move (keyed by the
             landing, so a second one arrives again). One box holds both and eases between their heights: the steps went in
             one frame and the rows under them jumped up by the difference. -->
        <HeightGlide v-if="attempt || landed">
            <RowNote v-if="attempt" variant="block">
                <ConnectAttempt
                    ref="attemptBlock"
                    :provider="provider"
                    :phase="attempt.phase"
                    :kind="attempt.kind"
                    :problem="attempt.problem"
                    :failure="attempt.failure"
                    :finishing="finishing"
                    @cancel="emit(`cancel`)"
                    @retry="emit(`retry`)"
                    @dismiss="emit(`dismiss`)"
                />
            </RowNote>
            <ConnectLanded
                v-else-if="landed"
                :key="`${landed.label}:${landed.who ?? ``}`"
                :landing="landed"
                :chat-label="chatLabel"
                @chat="emit(`chat`)"
            />
        </HeightGlide>

        <!-- Where the sign-in would stand, for the same reason: under the button that opened it. -->
        <ApiKeyForm v-if="keyForm" :provider="provider" :first="firstKey" @added="keyAdded" @close="keyAsked = false" />

        <RowNote v-if="notice" variant="block">
            <Notice :of="notice" size="sm" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="emit(`dismissNotice`)" />
        </RowNote>
        <RowNote v-if="hubFailure" variant="block">
            <Notice :of="hubFailure" size="sm" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="hub.dismissSaves(hubTargets)" />
        </RowNote>

        <!-- A sandbox too old to judge its accounts: every row reads unknown, and this says why and how to update. -->
        <RowNote v-if="accountsOutdated && rows.length > 0" variant="block">
            <SandboxOutdatedNotice :missing="t(`sandbox.aiAccountSection.outdatedMissing`)" />
        </RowNote>

        <!-- With accounts already here, a provider sold under several plans asks which one the next account is on: under
             the Add button it is asked for, not after the list. -->
        <RowNote v-if="rows.length > 0 && offersEstates && attempt === undefined" variant="block">
            <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span class="text-xs text-muted">{{ t(`connect.connect.whichPlan`) }}</span>
                <EstatePicker v-model="estate" :provider="provider" :label="t(`connect.connect.whichPlan`)" />
            </div>
        </RowNote>

        <!-- One sign-in at a time: said before the press that would end the other one, with the way back to it. -->
        <RowNote v-if="attempt === undefined && otherLive" variant="note" icon="info-circle">
            <span>{{ t(`connect.providerPanel.otherLive`, { other: otherName, provider: providerName }) }}</span>
            <button type="button" :class="ui.textButton(`ml-2`)" @click="emit(`show`, otherLive)">
                {{ t(`connect.providerPanel.showOther`, { other: otherName }) }}
            </button>
        </RowNote>

        <ConnectionRow
            v-for="row in shownRows"
            :key="row.key"
            :title="row.title"
            :state="connectionState(row.state)"
            :tone="row.state.kind === `blocked` && row.state.fix !== `wait` ? `warning` : row.status?.good ? `success` : `default`"
            :note="row.note"
            :note-busy="row.noteBusy"
            :status="row.status?.line"
            :status-busy="row.status?.busy"
            :activity="row.activity"
            :rename="row.rename"
            :headroom="row.headroom"
            :controls="row.verify && row.reconnect ? `under` : undefined"
            :exhausted="row.exhausted"
        >
            <template v-if="row.status?.why" #why><AccountWhyCard :provider="provider" :why="row.status.why" /></template>
            <template #control>
                <!-- The row's fix: provider verification and, when needed, a fresh sign-in. -->
                <VerifyPress v-if="row.verify" :url="row.verify.url" :phase="row.verification" @open="row.verify.open()" />
                <Button
                    v-if="row.reconnect && !signingInHere"
                    tier="accent"
                    :label="t(`ui.action.reconnect`)"
                    size="small"
                    :disabled="busy"
                    @click="ask(row.via, row.variant, row.loginHint)"
                />
                <RowMore v-if="row.save || row.disconnect" :items="moreOf(row)" :name="row.title" :busy="disconnecting.has(row.busy)" />
            </template>
        </ConnectionRow>
        <ContextMenu ref="waysMenu" :model="wayItems" :header="providerName" :min-width="11" />

        <RowNote
            v-if="shouldCollapse"
            variant="action"
            :icon="expanded ? `chevron-up` : `chevron-down`"
            :label="
                expanded
                    ? t(`ui.action.showLess`)
                    : t(`sandbox.aiAccountSection.showMoreAccounts`, { collapsedCount: rows.length - foldedRows.length })
            "
            @click="expanded = !expanded"
        />

        <!-- Nothing here yet: what connecting is like (before the press, since the press goes straight to the provider), and
             the button that does it; or, for a reader who may not connect it, who can and the press that asks them. -->
        <RowNote v-if="!holdsAny && attempt === undefined && !keyForm" variant="block">
            <div class="flex flex-col items-start gap-4">
                <div v-if="ways.length === 0 && !canShip" class="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted">
                    <span class="inline-flex min-w-0 items-center gap-2"><Icon name="lock" class="shrink-0" />{{ emptyLine }}</span>
                    <AccessAsk :reason="{ kind: `tier`, floor: `maintainer` }" :place="t(`shared.models`)" small />
                </div>
                <div v-if="freeKey" class="flex w-full flex-col items-start gap-3 border-b border-line pb-4" data-free-key>
                    <div class="flex flex-col gap-1">
                        <p class="text-sm font-medium text-content">{{ t(`connect.providerPanel.freeKeyTitle`, { key: freeKey.label }) }}</p>
                        <p class="text-xs text-muted">{{ t(`connect.providerPanel.freeKeyLine`, { vendor: spec?.vendor ?? freeKey.label }) }}</p>
                    </div>
                    <Button tier="accent" :label="t(`connect.providerPanel.useFreeKey`)" :disabled="busy" @click="keyAsked = true">
                        <template #icon><Icon name="key" /></template>
                    </Button>
                </div>
                <ConnectPreflight v-if="ways.length > 0 || canShip" :provider="provider" :found="found" />
                <!-- What the vendor may do about a sign-in here is known before it is made, not after. -->
                <Notice v-if="forbidden && ways.length > 0" tone="warning">{{ forbidden }}</Notice>
                <!-- The plan is the sign-in's own first step, so it is asked beside the button, before anything starts. -->
                <EstatePicker v-if="offersEstates" v-model="estate" :provider="provider" :label="t(`connect.connect.whichPlan`)" />
                <div v-if="mainWay || hubWant || offersKey" class="flex flex-wrap items-start gap-2">
                    <!-- Full size: on an empty card this is the one step the page is asking for, the start of a reader's first run. -->
                    <Button
                        v-if="mainWay"
                        :tier="freeKey ? `boring` : `accent`"
                        :label="t(`connect.providerPanel.connectWay`, { way: providerName })"
                        :disabled="busy"
                        @click="ask(mainWay.via, mainWay.variant)"
                    >
                        <template #icon><Icon name="sign-in" /></template>
                    </Button>
                    <Button
                        v-if="otherWays.length > 0"
                        tier="boring"
                        :label="t(`connect.providerPanel.otherWays`)"
                        :disabled="busy"
                        aria-haspopup="menu"
                        @click="chooseWay(otherWays, $event)"
                    >
                        <template #icon><Icon name="sign-in" /></template>
                    </Button>
                    <!-- Saved on the owner's computer from another of their sandboxes: the alternative to signing in here. -->
                    <HubTakeOffer v-if="hubWant" :want="hubWant" :disabled="busy" :small="false" />
                    <Button v-if="offersKey && !freeKey" tier="boring" :label="t(`connect.providerPanel.useKey`)" :disabled="busy" @click="keyAsked = true">
                        <template #icon><Icon name="key" /></template>
                    </Button>
                </div>
            </div>
        </RowNote>

        <!-- The vendor's keys after the accounts, then any found on the owner's computers. -->
        <ProviderKeys :provider="provider" :offer="canShip && !signingInHere" />
    </RowGroup>
</template>
