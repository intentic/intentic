<script setup lang="ts">
import { Button } from "@intentic/ui";
import { computed, inject, ref } from "vue";
import { RouterLink } from "vue-router";
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { modelsOnScreen } from "../../../models/conversations/run/signInOutcome";
import { accessKnown, anyProviderReady, hasSignIn } from "../../../models/providers/access";
import { providerWithheld } from "../../../models/providers/aiReach";
import AccessAsk from "../../../components/access/AccessAsk.vue";
import { providerDisplayLabel, providerVendor } from "../../../models/providers/providerCatalog";
import { turnDefaults } from "../../../models/conversations/run/turnDefaults";
import { useChat } from "../../../models/conversations/run/useChat";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import ChatChooseModelButton from "../models/ChatChooseModelButton.vue";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useTier } from "../../../client/sandbox/useTier";
import { modelsHref } from "../../../lib/routes/modelsPath";
import { useT } from "@intentic/ui/i18n";
import { ACCOUNT_NUDGE, PLANS_OFFERED } from "./accountNudge";
import ChatDockLine from "../dock/ChatDockLine.vue";

// The dock's line when this chat has nothing to send with. It sits beside a composer that stands
// whatever it says — it never replaced the box and never pitches a subscription unasked. Silent until `accessKnown`
// (both accounts and endpoints): a spinner over a usable composer is noise, and "not connected" is not a claim an
// unanswered read can make. Stands down while the empty chat above it offers the plans to connect (first/FirstPlans.vue),
// which is this same ask with the plans named.
//
// ONE WAY ON, AND IT IS THIS LINE'S PRESS (2026-10-25). It used to lead with "Choose a model" beside a "Connect a model"
// link, while the composer's pill read "Choose a model" and Send opened the same list: four doors, three to a list whose
// every row was locked. A reader with nothing connected cannot choose anything until something is connected, so that is
// the press: "Connect a model", or "Connect Claude" for a provider somebody picked. Only where something else here can
// run is another model the way on, and then the list leads and connecting this one follows. Send is disabled meanwhile
// and its Enter shakes this press (accountNudge.ts); the pill only states what the chat is on.
//
// It does NOT host a sign-in. A handshake is two steps with a trip to another tab between them, and eighty pixels over
// a composer is not where that belongs; Sandbox ▸ Models owns it, and this strip's job is to point at it — including when a
// sign-in started there is still waiting to be finished, or ended without connecting anything. Either way it can be put
// down from here: a reader who changed their mind should not have to go to Sandbox ▸ Models only to press Cancel.

const t = useT();

const view = usePaneView();
const { connected, provider } = view;
const { liveSignIn: live, cancelSignIn, signInFailure: failure, dismissSignInFailure } = useChat();

// The way back to a sign-in that ended badly starts it again: Sandbox ▸ Models starts a provider's sign-in when a link
// names one that is not connected yet (linkArrival).
const retryTo = computed(() => modelsHref({ provider: failure.value?.provider }));

// A sign-in is named as its card in Sandbox ▸ Models names it ("Claude"), not by the loop it runs ("Claude Code"): the
// strip and the card beside it called one sign-in by two names.
const signInName = (target: AgentProvider): string => providerSpec(target)?.accountLabel ?? providerDisplayLabel(target);
// Sandbox ▸ Models on screen beside this chat already shows the sign-in in flight, or how it failed, with its own Cancel and
// Try again: the strip stands down rather than saying it twice (signInOutcome.ts).
const shownBeside = computed(() => modelsOnScreen.value && (live.value !== undefined || failure.value !== undefined));

// Connecting is Full access's, and that of someone given AI accounts of their own: the daemon refuses anyone else's
// sign-in, and the hub withholds the section that holds it. Anyone else is told who can, rather than offered a door that
// opens on nothing.
const { canShip } = useTier();
const { holds } = useAccess();
const mayConnect = computed(() => canShip.value || holds(`ownAccounts`));

// Whether a vendor may be named at all: only a provider the owner actually chose. With nothing stored this chat is
// sitting on a floor the app picked (turnDefaults.ts), and naming it would tell a first-run reader that some
// particular vendor is missing from a sandbox where they never asked for one — the app is not any vendor's.
const chosen = computed(() => turnDefaults.provider.value === provider.value);
const providerName = computed(() => providerVendor(provider.value));

// Whether something else in this sandbox can run: then this chat's provider is named (it is a started chat's, or the
// reader's own pick; a fresh one on the app's floor would already have been moved onto what runs, useChat-accounts.ts)
// and another model is the way on.
const others = computed(() => anyProviderReady());
const named = computed(() => chosen.value || others.value);
// A named provider with a sign-in of its own is connected by name, on its own tile; anything else (nothing named, an
// endpoint) opens the page on the reader's choice.
const byName = computed(() => named.value && hasSignIn(provider.value));
const connectTo = computed(() => modelsHref({ open: byName.value ? provider.value : undefined }));
const connectLabel = computed(() =>
    byName.value ? t(`chat.chatAccountPanel.connectProvider`, { providerName: providerName.value }) : t(`chat.words.connectAModel`),
);

// This chat sits on a provider the reader may not run (Access ▸ People): somebody else started it there, or the owner
// narrowed their AI accounts since. Connected, so "isn't connected" would be false and Connect no way on; the provider
// is named as the picker's lane names it, beside the one press that changes it: another model of theirs, or, with none,
// asking the owner.
const withheld = computed(() => providerWithheld(provider.value));

// A turn still live on a provider that is no longer here: its key was removed (or its account disconnected) while the
// turn waited on something, and it fails at its next model call, which can be hours away (a subagent wait). The line
// says so, and its press stops that turn on the way to another model: a pick onto another provider is otherwise held
// until the turn ends (paneModelPick.ts), and for eight minutes on 2026-11-06 every pick here seemed to do nothing.
const { turnStoppable } = view;
const stranded = computed(() => turnStoppable.value && others.value);

const gateLine = computed(() => {
    if (stranded.value) {
        return t(`chat.chatAccountPanel.goneMidTurn`, { providerName: providerName.value });
    }
    return named.value ? t(`chat.chatAccountPanel.isntConnectedInSandbox`, { providerName: providerName.value }) : t(`chat.chatAccountPanel.noModelYet`);
});

// Each press on a composer that cannot send shakes the way on, keyed so a second press shakes it again.
const nudge = inject(ACCOUNT_NUDGE, ref(0));
const plansOffered = inject(PLANS_OFFERED, ref(false));
</script>

<template>
    <!-- A sign-in already under way, wherever it was started: back to where it can be finished, or put down from here. -->
    <!-- Not a spinner: nothing is loading, the next move is the reader's. -->
    <ChatDockLine
        v-if="accessKnown && live && !shownBeside"
        seat="account"
        :about="`sign-in:${live.provider}`"
        icon="clock"
        tone="busy"
        :title="t(`chat.chatAccountPanel.signInWaiting`, { provider: signInName(live.provider) })"
        prose
        role="status"
    >
        <template #actions>
            <Button size="small" thumb tier="quiet" @click="cancelSignIn">{{ t(`ui.action.cancel`) }}</Button>
            <Button :as="RouterLink" :to="modelsHref()" size="small" thumb tier="accent">{{ t(`chat.chatAccountPanel.finishSignIn`) }}</Button>
        </template>
    </ChatDockLine>

    <!-- A sign-in that ended without connecting anything says so once, here as in Sandbox ▸ Models, until tried again or put away. -->
    <!-- Named first: the daemon's own sentence under it does not always say which provider it was about. -->
    <ChatDockLine
        v-else-if="accessKnown && failure && !shownBeside"
        seat="account"
        :about="`sign-in-failed:${failure.provider}`"
        icon="exclamation-circle"
        tone="danger"
        :title="t(`chat.chatAccountPanel.didntConnect`, { provider: signInName(failure.provider) })"
        prose
        role="alert"
    >
        <template #detail>{{ failure.message }}</template>
        <template #actions>
            <Button size="small" thumb tier="quiet" @click="dismissSignInFailure">{{ t(`ui.action.dismiss`) }}</Button>
            <Button :as="RouterLink" :to="retryTo" size="small" thumb tier="accent">{{ t(`ui.action.tryAgain`) }}</Button>
        </template>
    </ChatDockLine>

    <!-- On a model that isn't the reader's: another of theirs where they have one, else asking the owner for one. -->
    <!-- Named as the chat's own provider where somebody chose it or a started chat sits on it; a first chat on the app's floor names no vendor. -->
    <ChatDockLine
        v-else-if="accessKnown && withheld"
        seat="account"
        :about="`withheld:${provider}`"
        icon="lock"
        tone="quiet"
        :title="named ? t(`chat.chatAccountPanel.notShared`, { provider: providerDisplayLabel(provider) }) : t(`chat.modelPicker.nothingShared`)"
        prose
        data-account-gate
        data-account-withheld
    >
        <template #actions>
            <ChatChooseModelButton
                v-if="others"
                :key="`choose-${nudge}`"
                :label="t(`chat.chatAccountPanel.chooseAnother`)"
                tier="accent"
                :class="{ 'ui-shake': nudge > 0 }"
            />
            <span v-else :key="`ask-${nudge}`" class="inline-flex items-center gap-2" :class="{ 'ui-shake': nudge > 0 }">
                <AccessAsk :reason="{ kind: `ai-accounts` }" :place="t(`shared.chat`)" tier="accent" small />
            </span>
        </template>
    </ChatDockLine>

    <!-- Nothing to send with: the one press that changes that. Another model where something else runs; else connecting one. -->
    <ChatDockLine
        v-else-if="accessKnown && !connected && !plansOffered && !shownBeside"
        seat="account"
        :about="`gate:${provider}`"
        icon="th-large"
        tone="quiet"
        :title="gateLine"
        prose
        data-account-gate
    >
        <!-- Who can, where this reader cannot: nothing to press, so it is said under the line. -->
        <template v-if="!others && !mayConnect" #detail>{{ t(`chat.chatAccountPanel.whoConnects`) }}</template>
        <template v-if="others || mayConnect" #actions>
            <template v-if="others">
                <Button v-if="mayConnect && byName" :as="RouterLink" :to="connectTo" size="small" thumb tier="quiet">{{ connectLabel }}</Button>
                <ChatChooseModelButton
                    :key="`choose-${nudge}`"
                    :label="stranded ? t(`chat.chatAccountPanel.stopAndSwitch`) : t(`chat.chatAccountPanel.chooseAnother`)"
                    :stops-turn="stranded"
                    tier="accent"
                    :class="{ 'ui-shake': nudge > 0 }"
                />
            </template>
            <!-- A real link, so hover shows where it goes and Ctrl/Cmd-click opens it elsewhere. On Home it opens in the chat's place (lib/routes/homeDetour.ts). -->
            <Button v-else :key="`connect-${nudge}`" :as="RouterLink" :to="connectTo" size="small" thumb tier="accent" :class="{ 'ui-shake': nudge > 0 }">
                {{ connectLabel }}
            </Button>
        </template>
    </ChatDockLine>
</template>
