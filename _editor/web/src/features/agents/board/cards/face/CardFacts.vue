<!-- What an agent runs on and where, the full card's facts line (AgentCard): the sandbox when it is not the reader's own,
     whose it is, the model, the machine, the login, the branch and what it changed, and the geek metrics while opted in.
     A slim card (boardGrid.ts `CardFit`) draws none of it: the card's chat says it whole. -->
<script setup lang="ts">
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { useAuth } from "../../../../../client/auth/useAuth";
import { sessionMark } from "../../../../../models/agent-status/ownership";
import { boxImageOf, boxNameOf } from "../../../../../models/fleet/fleetScope";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { providerAccounts } from "../../../../../models/providers/providerAccounts";
import { apiKeyName, modelLabelFor } from "../../../../../models/providers/providerCatalog";
import { shortModelLabel } from "../../../../../models/providers/shortModelLabel";
import ModelMark from "../../../../../parts/providers/ModelMark.vue";
import { presenceOthers } from "../../../../../workbench/presence/usePresence";
import SessionMetrics from "../../../metrics/SessionMetrics.vue";
import { keyBadge, sessionLogin, soleApiKey } from "../../session/accountChip";
import OwnerMark from "../../session/OwnerMark.vue";
import SessionChip from "../../session/SessionChip.vue";
import StartedFrom from "../../session/StartedFrom.vue";
import CardDiff from "./CardDiff.vue";
import CutFact from "./CutFact.vue";
import { type FactCuts, useFactFit } from "./factCuts";

const props = defineProps<{
    agent: FleetAgent;
    // A finished card that asks nothing (AgentCard's `receipt`): its diff flattens to the line's own ink.
    receipt: boolean;
    // The card of an automation's or an extension's runs, titled by it (extensionRuns.stackTitleOf): no branch, whose
    // name is the automation's again with a stamp, and no model or login, which its setup picked and every run repeats;
    // both are rows of the disc's hover (AgentCard's `tileHint`). What is news stays: whose it is, another sandbox or
    // machine, its diff. The run's own page names the branch.
    stacked?: boolean;
    // What the line has given up, kept to its room from here and read by the clock closing its row too (AgentCardClock).
    cuts: FactCuts;
}>();

const t = useT();
const { user } = useAuth();
const localOnly = computed(() => props.agent.sandboxId === undefined);
// Whose it is, decided here rather than inside the mark, since the line the mark rides must know whether it has
// anything at all to draw: a card of the reader's own says nothing about ownership and spends no row on it.
const provenance = computed(() => sessionMark(props.agent, user.value?.email, presenceOthers.value));
// Sandbox chip contents, or nothing when this is the box the app is already pointed at.
// Read live from the roster rather than passed in, since the owner can rename or re-image a sandbox at any time.
const box = computed(() =>
    props.agent.sandboxId === undefined
        ? undefined
        : { name: boxNameOf.value.get(props.agent.sandboxId) ?? t(`agents.agentCard.anotherSandbox`), image: boxImageOf.value.get(props.agent.sandboxId) },
);
// Context is deliberately absent: it is a row of the identity tile's hover (AgentCard's `tileHint`), so a card whose only stat
// was its context opens no summary row at all.
// The line is the same however the sandbox runs (useAudience.ts): a hands-off one lands the work, and its reader still
// asks which model, login, machine and session did it.
// The cost is a row of the tile's hover (a total with no denominator, asking no press): in the summary row it was a stat,
// and a stat takes a row of its own, so it cost every finished card a line. The diff rides the branch's line (CardDiff),
// and a stack's its title row (CardStackFigures).
// Which provider/model the next turn is picked to run on: an open conversation's selection reaches this card through
// the fleet projection, so this agrees with the composer even before that turn starts. The tile wears no provider mark.
const model = computed(() => {
    if (props.stacked === true) {
        return undefined;
    }
    return props.agent.model === undefined ? providerLabel(props.agent.provider) : modelLabelFor(props.agent.provider, props.agent.model);
});
// Which login actually served this turn (the turn's own session frame, not the composer's pick), read against the
// window's account list; folded into the owner's hover when it is the owner's own (sessionLogin).
const login = computed(() => sessionLogin(providerAccounts.value[props.agent.provider] ?? [], props.agent.account, provenance.value));
const account = computed(() => (props.stacked === true ? undefined : (login.value.badge ?? keyBadge(apiKeyName(props.agent.provider)))));
// A lone key's name is among the first things to go; a login's, or one key's of several, is the last.
const spareKey = computed(() => account.value?.icon === `key` && soleApiKey());

useFactFit(useTemplateRef<HTMLElement>(`line`), props.cuts);
</script>

<template>
    <!-- ONE LINE, NEVER WRAPPED: a second line of metadata cost the card a row for its least-read facts. What does not fit
         gives way one fact at a time, whole or down to its glyph, in the order factCuts.ts sets: a CutFact is one step of it.
         THE LOGIN IS THE LAST THING CUT, on a phone as anywhere: it is on no step, so it is only shortened once the rest of
         the line is glyphs, and whose it is just before it. No number is ever cut, since a cut one reads as another. -->
    <div ref="line" class="relative flex min-w-0 items-center gap-x-3 overflow-hidden whitespace-nowrap text-2xs text-subtle empty:hidden">
        <!-- NO DOT BEFORE A FACT THAT LEADS WITH ITS OWN GLYPH (the runner's desktop, the branch's code mark, the
             account's person, the model's mark): the glyph already parts it from the one before. The dot stays only between
             the two facts that are bare words, whose it is and the model's name. -->
        <!-- Which sandbox this agent is in, shown only when it isn't the reader's own; leads the line since it changes what every other number means. -->
        <span
            v-if="box !== undefined"
            class="flex shrink-0 items-center gap-1 rounded bg-content/10 px-2.5 py-1 text-muted"
            v-tooltip.top="{ title: t(`agents.words.otherSandbox`), rows: [{ label: t(`agents.words.sandbox`), value: box.name }] }"
        >
            <SandboxLogo :size="12" :image="box.image ?? null" :name="box.name" class="shrink-0" />
            <CutFact step="sandbox" :cuts="cuts" class="max-w-36 truncate">{{ box.name }}</CutFact>
        </span>
        <!-- Whose it is leads what it runs on: for a card that isn't the reader's own, that outranks the model. -->
        <OwnerMark v-if="provenance !== undefined" :mark="provenance" :own-account="login.own" />
        <!-- Pulled back into the line's wider gap when a dot leads it, so the dot sits as close to whose it is as to the model. -->
        <CutFact v-if="model !== undefined" step="model" :cuts="cuts" class="flex shrink-0 items-center">
            <span class="inline-flex items-center gap-1.5" :class="provenance === undefined ? `` : `-ml-1.5`">
                <span v-if="provenance !== undefined">·</span>
                <span class="max-w-40 truncate text-muted" v-tooltip.top="model">{{ shortModelLabel(model) }}</span>
            </span>
            <template #short><ModelMark :provider="agent.provider" :model="agent.model" :label="model" /></template>
        </CutFact>
        <!-- Where it's running, shown only when that's somewhere other than here: the fleet spreads work across machines without a per-agent choice. -->
        <span
            v-if="agent.runner !== undefined"
            class="flex shrink-0 items-center gap-1"
            v-tooltip.top="{ title: t(`agents.agentCard.runner`), rows: [{ label: t(`agents.agentCard.machine`), value: agent.runner }] }"
        >
            <Icon name="desktop" class="shrink-0 text-2xs" />
            <CutFact step="machine" :cuts="cuts" class="max-w-32 truncate">{{ agent.runner }}</CutFact>
        </span>
        <!-- Nothing renders if the sandbox can't name the account. Floored past its glyph and gap, so a letter of it always
             stands and a read of the squeezed line (factCuts.ts) counts them. -->
        <span v-if="account !== undefined" v-tooltip.top="account.hint" class="flex items-center gap-1" :class="spareKey ? 'shrink-0' : 'min-w-6 shrink'" data-card-login>
            <Icon :name="account.icon" class="shrink-0 text-2xs" />
            <CutFact v-if="spareKey" step="key" :cuts="cuts" class="max-w-40 truncate">{{ account.label }}</CutFact>
            <span v-else class="truncate" data-line-name>{{ account.label }}</span>
        </span>
        <!-- Abbreviated on the card, full string on hover; a label, not a control (copy is on the right-click menu). -->
        <template v-if="agent.branch !== undefined && stacked !== true">
            <CutFact step="branch" :cuts="cuts" class="flex shrink-0 items-center"><SessionChip :branch="agent.branch" /></CutFact>
            <CutFact step="from" :cuts="cuts" class="flex max-w-56 shrink-0 items-center"><StartedFrom :from="agent.branches" /></CutFact>
        </template>
        <!-- What the branch changed, alongside the other metadata; a stack's is on its title row instead (CardStackFigures). -->
        <CutFact v-if="stacked !== true" step="diff" :cuts="cuts" class="flex shrink-0 items-center"><CardDiff :agent="agent" :receipt="receipt" /></CutFact>
        <!-- Opt-in geek metrics: what its processes and those of everything grouped under it hold now, beside the other metadata rather than on a row of its own. Draws only when the board provides a reading naming this conversation, so never for another box's card. A stack's card draws them on its title row instead (CardStackFigures), since here they were the line's only fact and cost the card a second row. -->
        <CutFact v-if="localOnly && stacked !== true" step="metrics" :cuts="cuts" class="flex shrink-0 items-center"><SessionMetrics :card="agent.id" /></CutFact>
    </div>
</template>
