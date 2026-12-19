<!-- THE CARD'S NOTICES, one at a time by priority (cardNotice.ts): what a full agent card reports under its title (why it
     stopped, landed work taken back out, work left where nobody lands it, what its land did in the owner's folder, its
     checkout's size), the most pressing alone and the rest behind a quiet "2 more" at the end of its line, opened on this
     card only. Each keeps the look it had on a line of its own (AgentCard). -->
<script setup lang="ts">
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import type { CardLine } from "../../../../../models/agent-status/agentStatus-chips";
import type { ReachLine } from "../../../../../models/fleet/board/reachLine";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import LandingWords from "../../../../../parts/fleet/LandingWords.vue";
import { useVocabulary } from "../../../../../workbench/views/vocabulary";
import { type LandedAway, landedDelivery } from "../../../fleet/agentStatus-land";
import { CARD_DISK_MARK_BYTES, checkoutTotal } from "../../../../sandbox/overview/storage/checkoutsView";
import { useCheckoutSizes } from "../../../../sandbox/overview/storage/useCheckoutSizes";
import CardDiskUse from "../CardDiskUse.vue";
import CardStrandedClones from "../CardStrandedClones.vue";
import { type CardNotice, noticesDrawn } from "./cardNotice";
import CardFailure from "./CardFailure.vue";

const t = useT();
const words = useVocabulary();

const props = defineProps<{
    agent: FleetAgent;
    // The card reads these itself too (its corner, its land presses, its compact face), so it hands them over.
    failure: CardLine | undefined;
    reach: ReachLine | undefined;
    away: LandedAway | undefined;
    dense?: boolean;
    busy: boolean;
    relanding: boolean;
}>();
const emit = defineEmits<{ reland: [] }>();

// What its last land did in the folder on the owner's computer, for a project folder attached to this computer's own
// sandbox (landedDelivery): a fact with no press, so the archive keeps it too.
const delivery = computed(() => landedDelivery(props.agent));
// What its checkout held at the last scan, once that is worth freeing: this sandbox's cards only, the scan is this daemon's.
const checkoutSizes = useCheckoutSizes();
const diskMark = computed(() => {
    const row = props.agent.sandboxId === undefined ? checkoutSizes.value.get(props.agent.id) : undefined;
    return row !== undefined && checkoutTotal(row) >= CARD_DISK_MARK_BYTES ? row : undefined;
});

const open = ref(false);
const present = computed(
    () =>
        ({
            failure: props.failure !== undefined,
            away: props.away !== undefined,
            // The clones' ways out stand under the reach line, which a clone holding work always makes a warning.
            reach: props.reach?.tone === `warning`,
            delivery: delivery.value !== undefined,
            disk: diskMark.value !== undefined,
        }) satisfies Record<CardNotice, boolean>,
);
const notices = computed(() => noticesDrawn(present.value, open.value));
// Opened, the rest stay open until there is one notice or none left to fold again.
watch(
    () => Object.values(present.value).filter(Boolean).length,
    (count) => {
        if (count <= 1) {
            open.value = false;
        }
    },
);
</script>

<template>
    <div v-if="notices.drawn.size > 0" class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2" :class="dense ? 'gap-y-1.5' : 'gap-y-2'">
        <CardFailure v-if="failure !== undefined && notices.drawn.has(`failure`)" :failure="failure" :dense="dense" class="col-start-1" />

        <!-- Work it landed that is no longer in the tree. One row (fact left, press right), not a stack: Land again takes the
             Ready button's place, since Land now would leave the discarded half missing. -->
        <div v-if="away !== undefined && notices.drawn.has(`away`)" class="col-start-1 flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
            <!-- Muted when an agent took it out: a fact about its own tidying, not a press this card owes anyone. -->
            <span
                v-tooltip.top="away.tip"
                class="inline-flex shrink-0 items-start gap-1.5 text-2xs leading-snug"
                :class="away.offerReland ? `text-warning` : `text-muted`"
            >
                <Icon :name="away.icon" class="shrink-0 text-2xs" /><span class="min-w-0"
                    >{{ away.text
                    }}<template v-if="away.hint !== undefined">
                        <span class="text-subtle"> ({{ away.hint }})</span></template
                    ></span
                >
            </span>
            <!-- No resting glyph: the line above it already leads with this exact icon, and a repeat would read as a stutter. -->
            <Button
                v-if="away.offerReland"
                size="small"
                tier="quiet"
                :disabled="busy || relanding"
                v-tooltip.top="{ title: words.landAgain, note: t(`agents.agentCard.landAgainHint`) }"
                class="shrink-0 whitespace-nowrap"
                @click.stop="emit(`reland`)"
            >
                <template v-if="relanding"><Icon name="spinner" spin class="text-2xs" /><LandingWords :agent="agent" /></template
                ><template v-else>{{ words.landAgain }}</template>
            </Button>
        </div>

        <!-- Where its last turn's work went besides its branch, when it is work nobody will review or land: the worst of it
             in one line cut short, every place in the hover. A push is the card corner's glyph instead. -->
        <p
            v-if="reach?.tone === `warning` && notices.drawn.has(`reach`)"
            class="col-start-1 flex min-w-0 items-baseline gap-2 text-2xs text-warning"
            data-reach
            v-tooltip.top.lines="reach.detail"
        >
            <Icon name="exclamation-triangle" class="shrink-0 text-2xs" />
            <span class="min-w-0 flex-1 truncate">{{ reach.text }}</span>
        </p>
        <!-- A clone of its own the reach names: folded into its repository, or made a workspace repo (CardStrandedClones). -->
        <CardStrandedClones v-if="reach !== undefined && notices.drawn.has(`reach`)" :agent="agent" class="col-start-1" />

        <!-- What the land did in the owner's own folder: warm only where they have something to look at or do, and the paths it kept out in the hover. -->
        <p
            v-if="delivery !== undefined && notices.drawn.has(`delivery`)"
            v-tooltip.top="delivery.tip"
            class="col-start-1 flex min-w-0 items-start gap-1.5 text-2xs leading-snug"
            :class="delivery.warm ? `text-warning` : `text-muted`"
        >
            <Icon :name="delivery.icon" class="shrink-0 text-2xs" /><span class="line-clamp-2 min-w-0">{{ delivery.text }}</span>
        </p>

        <!-- What its checkout held at the last scan, once that is worth freeing (CardDiskUse). -->
        <CardDiskUse v-if="diskMark !== undefined && notices.drawn.has(`disk`)" :row="diskMark" class="col-start-1" />

        <!-- The rest of them, at the end of the first one's line, opened on this card alone in the same order. -->
        <button
            v-if="notices.folded > 0 || open"
            type="button"
            :class="ui.textButton({ tone: `subtle`, size: `xs`, flush: true }, `col-start-2 row-start-1 flex items-baseline`)"
            :aria-expanded="open"
            data-notices-more
            @click.stop="open = !open"
        >
            {{ open ? t(`agents.agentCard.noticesLess`) : t(`agents.agentCard.noticesMore`, { count: notices.folded }) }}
            <Icon :name="open ? `chevron-up` : `chevron-down`" class="text-2xs" />
        </button>
    </div>
</template>
