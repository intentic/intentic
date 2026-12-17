<!-- What an agent runs on and where, the full card's facts line (AgentCard): the sandbox when it is not the reader's own,
     whose it is, the model, the machine, the login, the branch and what it changed, and the geek metrics while opted in.
     A slim card (boardGrid.ts `CardFit`) draws none of it: the card's chat says it whole. -->
<script setup lang="ts">
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { SandboxLogo, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAudience } from "../../../../../app/useAudience";
import { useAuth } from "../../../../../client/auth/useAuth";
import { sessionMark } from "../../../../../models/agent-status/ownership";
import { boxImageOf, boxNameOf } from "../../../../../models/fleet/fleetScope";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { providerAccounts } from "../../../../../models/providers/providerAccounts";
import { apiKeyName, modelLabelFor, shortModelLabel } from "../../../../../models/providers/providerCatalog";
import { presenceOthers } from "../../../../../workbench/presence/usePresence";
import SessionMetrics from "../../../metrics/SessionMetrics.vue";
import { keyBadge, sessionLogin } from "../../session/accountChip";
import OwnerMark from "../../session/OwnerMark.vue";
import SessionChip from "../../session/SessionChip.vue";
import { diffCount, diffTip } from "../cardPresses";

const props = defineProps<{
    agent: FleetAgent;
    // A finished card that asks nothing (AgentCard's `receipt`): its diff flattens to the line's own ink.
    receipt: boolean;
    // The card of an automation's or an extension's runs, titled by it (extensionRuns.stackTitleOf): no branch, whose
    // name is the automation's again with a stamp, and no model or login, which its setup picked and every run repeats;
    // both are rows of the disc's hover (AgentCard's `tileHint`). What is news stays: whose it is, another sandbox or
    // machine, its diff. The run's own page names the branch.
    stacked?: boolean;
}>();

const t = useT();
const { mobile } = useDevice();
const { user } = useAuth();
const { maker } = useAudience();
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
// Gated on exactly what it renders, no more and no less: gating on a subset hides what should show, a superset opens an
// empty strip.
// The diff chip's own condition, not merely `diff exists`, since renames alone render nothing.
// Context is deliberately absent: it is a row of the identity tile's hover (AgentCard's `tileHint`), so a card whose only stat
// was its context opens no summary row at all.
// A maker's card drops cost, diff, model and login, which crowd a narrow card and mean nothing to a non-coder. A coder's
// cost is a row of the tile's hover (a total with no denominator, asking no press): in the summary row it was a stat,
// and a stat takes a row of its own, so it cost every finished card a line. Its diff rides the branch's line.
const diffShown = computed(() => !maker.value && props.agent.diff !== undefined && (props.agent.diff.insertions > 0 || props.agent.diff.deletions > 0));
// Which provider/model the next turn is picked to run on: an open conversation's selection reaches this card through
// the fleet projection, so this agrees with the composer even before that turn starts. The tile wears no provider mark.
const model = computed(() => {
    if (maker.value || props.stacked === true) {
        return undefined;
    }
    return props.agent.model === undefined ? providerLabel(props.agent.provider) : modelLabelFor(props.agent.provider, props.agent.model);
});
// Which login actually served this turn (the turn's own session frame, not the composer's pick), read against the
// window's account list; folded into the owner's hover when it is the owner's own (sessionLogin).
const login = computed(() => (maker.value ? {} : sessionLogin(providerAccounts.value[props.agent.provider] ?? [], props.agent.account, provenance.value)));
const account = computed(() =>
    props.stacked === true ? undefined : (login.value.badge ?? (maker.value ? undefined : keyBadge(apiKeyName(props.agent.provider)))),
);
</script>

<template>
    <!-- The card hands its `data-shares` through: whether this line shares its row with the land presses. -->
    <!-- ONE LINE, NEVER WRAPPED: a second line of metadata cost the card a row for its least-read facts. What does not
         fit collapses by rank instead, each fact keeping its hover: the login first, down to its person glyph, then the
         branch down to its branch glyph, then the machine down to its desktop glyph, and only then are the words
         (sandbox, owner, model) cut short with an ellipsis. The shrink weights are that rank: a factor a hundred times
         another's takes nearly all of the squeeze before the other gives any. The numbers (diff, geek metrics) never
         shrink, since a cut number reads as a different one; on a card too narrow even for the glyphs the line's end
         is clipped rather than wrapped. -->
    <div class="flex min-w-0 items-center gap-x-3 overflow-hidden whitespace-nowrap text-2xs text-subtle empty:hidden">
        <!-- NO DOT BEFORE A FACT THAT LEADS WITH ITS OWN GLYPH (the runner's desktop, the branch's code mark, the
             account's person): the glyph already parts it from the one before. The dot stays only between the two
             facts that are bare words, whose it is and the model. -->
        <!-- Which sandbox this agent is in, shown only when it isn't the reader's own; leads the line since it changes what every other number means. -->
        <span
            v-if="box !== undefined"
            class="flex min-w-8 shrink items-center gap-1 overflow-hidden rounded bg-content/10 px-2.5 py-1 text-muted"
            v-tooltip.top="{ title: t(`agents.words.otherSandbox`), rows: [{ label: t(`agents.words.sandbox`), value: box.name }] }"
        >
            <SandboxLogo :size="12" :image="box.image ?? null" :name="box.name" class="shrink-0" />
            <span class="truncate">{{ box.name }}</span>
        </span>
        <!-- Whose it is leads what it runs on: for a card that isn't the reader's own, that outranks the model. -->
        <OwnerMark v-if="provenance !== undefined" :mark="provenance" :own-account="login.own" />
        <!-- Floored at a few letters ("Opu…"), never squeezed to nothing; the hover always names it, since the line may cut it. -->
        <!-- Pulled back into the line's wider gap when a dot leads it, so the dot sits as close to whose it is as to the
             model; the pull is the wrapper's, since its own clip would cut a dot pulled out past its edge. -->
        <span
            v-if="model !== undefined"
            class="inline-flex min-w-10 shrink items-center gap-1.5 overflow-hidden"
            :class="provenance === undefined ? `` : `-ml-1.5`"
        >
            <span v-if="provenance !== undefined" class="shrink-0">·</span>
            <span class="truncate text-muted" v-tooltip.top="model">{{ shortModelLabel(model) }}</span>
        </span>
        <!-- Where it's running, shown only when that's somewhere other than here: the fleet spreads work across machines without a per-agent choice. -->
        <span
            v-if="agent.runner !== undefined && !maker"
            class="flex min-w-3 shrink-[100] items-center gap-1 overflow-hidden"
            v-tooltip.top="{ title: t(`agents.agentCard.runner`), rows: [{ label: t(`agents.agentCard.machine`), value: agent.runner }] }"
        >
            <Icon name="desktop" class="shrink-0 text-2xs" />
            <span class="truncate">{{ agent.runner }}</span>
        </span>
        <!-- Not on a phone: which login served the turn is the line's least-read fact, and on a phone's width it was the one that broke the line in two. -->
        <span v-if="account !== undefined && !mobile" v-tooltip.top="account.hint" class="inline-flex min-w-3 shrink-[10000] items-center gap-1 overflow-hidden">
            <Icon :name="account.icon" class="shrink-0 text-2xs" />
            <span class="truncate">{{ account.label }}</span>
        </span>
        <!-- Abbreviated on the card, full string on hover; a label, not a control (copy is on the right-click menu). -->
        <!-- Clipped on the card, full identity on hover; nothing renders if the sandbox can't name the account. -->
        <!-- Wrapped, since the chip draws more than one root (the branch, and where it started from) and so takes no class. -->
        <span v-if="agent.branch !== undefined && !maker && stacked !== true" class="flex min-w-3 shrink-[1000] items-center gap-1 overflow-hidden">
            <SessionChip :branch="agent.branch" :from="agent.branches" />
        </span>
        <!-- What the branch changed, alongside the other metadata. A label, not a control: a click on it selects the card like anywhere else (the bar's icons open the review); red and green mark a live diff. -->
        <span
            v-if="diffShown && agent.diff !== undefined"
            class="shrink-0 font-mono tabular-nums"
            :aria-label="t(`agents.agentCard.viewChangesCount`, { added: agent.diff.insertions, removed: agent.diff.deletions })"
            v-tooltip.top="diffTip(agent.diff)"
        >
            <span :class="receipt ? '' : 'text-success'">+{{ diffCount(agent.diff.insertions) }}</span>
            <span :class="receipt ? '' : 'text-danger'"> −{{ diffCount(agent.diff.deletions) }}</span>
        </span>
        <!-- Opt-in geek metrics: what its processes and those of everything grouped under it hold now, beside the other metadata rather than on a row of its own. Draws only when the board provides a reading naming this conversation, so never for another box's card. -->
        <SessionMetrics v-if="localOnly" :card="agent.id" />
    </div>
</template>
