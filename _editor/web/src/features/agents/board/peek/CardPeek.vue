<!-- WHAT A CARD'S FACE LEAVES OUT, in the board's peek: each mark on it in words, then its figures (peekFigures.ts). Whatever the
     card shows whole is not said again (`shown`), so on a card with room for its words this is a line or two. Nothing here is a
     press: the panel lets the pointer through to the board under it (BoardPeek). -->
<script setup lang="ts">
import { formatElapsed, timeAgo, toneInk } from "@intentic/ui";
import type { IconName, Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { FamilyChip } from "../../../../models/agent-status/agentStatus-chips";
import { SELF_START_GLYPHS } from "../../../../models/agent-status/agentStatus-clock";
import { activityIcon } from "../../../../models/agent-status/agentStatus-meta";
import { parkVerb, verbNamesReason } from "../../../../models/agent-status/agentStatus-attention";
import { isSealed } from "../../../../models/agent-status/sealView";
import { stampName, stampState, stampTone, stampUnviewed, stampWhere } from "../../../../models/fleet/board/stamps";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { autoApproveWorn } from "../../../../parts/fleet/autoApproveWorn";
import StampBadge from "../../../../parts/fleet/StampBadge.vue";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { landedDelivery } from "../../fleet/agentStatus-land";
import { useSessionFigure } from "../../metrics/sessionFigure";
import { useCardReading } from "../cards/cardReading";
import PeekFigures from "./PeekFigures.vue";
import { type PeekFigure, usePeekFigures } from "./peekFigures";
import PeekLine from "./PeekLine.vue";

const props = defineProps<{
    agent: FleetAgent;
    call?: FamilyChip | undefined;
    // It rides in the tray of the card that started it, so where it came from is right above it.
    riding?: boolean;
    // The words the card shows whole (shownWords.ts).
    shown: string;
}>();

const t = useT();
const vocabulary = useVocabulary();
const agentOf = (): FleetAgent => props.agent;
const says = (words: string): boolean => props.shown.includes(words);
const reading = useCardReading(agentOf, () => props.call);
const { title, chip, meta, working, clock, activityText, failure, away, reach, stamps, couldDo, unsentWords } = reading;
const sealed = computed(() => isSealed(props.agent));

interface Line {
    readonly fact: string;
    readonly icon?: IconName | undefined;
    readonly ink?: string | undefined;
    readonly head?: string | undefined;
    readonly also?: readonly (string | undefined)[];
    readonly quote?: string | undefined;
    readonly figures?: readonly PeekFigure[];
}
const figuresOf = (tip: Tip | undefined): readonly PeekFigure[] =>
    (tip?.rows ?? []).flatMap(({ label, value, tone }) => (String(value).trim() === `` ? [] : [{ fact: `clock`, label, value: String(value), tone }]));
const unsaid = (words: string | undefined): string | undefined => (words === undefined || says(words) ? undefined : words);

// The corner says nothing where the ask's press names what it waits on ("Answer"), and neither does this (AgentCard `pressSays`).
const pressSays = (): boolean => {
    const verb = parkVerb(props.agent);
    return verb !== undefined && verbNamesReason(props.agent) && says(verb);
};
// How long the turn has run, to the second, where the card's corner has room for its largest unit alone.
const ran = computed(() => {
    const { startedAt } = props.agent;
    return working.value && startedAt !== undefined ? unsaid(formatElapsed((clock.now.value - startedAt) / 1000)) : undefined;
});
// How it stands: the corner's word where the card has only its glyph, and what it is doing while it works, else how its last
// turn ended, which "New" and "Updated" leave out.
const standing = computed((): Line | undefined => {
    const word = chip.value;
    const news = word?.variant === `primary`;
    const how = working.value ? (activityText.value ?? t(`ui.status.working`)) : word === undefined || news ? meta.value.label : undefined;
    const [head, ...also] = [
        pressSays() ? undefined : unsaid(word?.label),
        unsaid(how),
        ran.value,
        props.agent.landsWithNextTurn === true ? vocabulary.value.landsWithNextTurn : undefined,
    ].filter((words) => words !== undefined);
    if (head === undefined) {
        return undefined;
    }
    if (word !== undefined && head === word.label) {
        return { fact: `standing`, icon: word.icon ?? `circle-fill`, ink: toneInk(word.variant), head, also };
    }
    return working.value
        ? { fact: `standing`, icon: activityIcon(props.agent.activity?.tool), ink: `text-link`, head, also }
        : { fact: `standing`, icon: meta.value.icon, ink: meta.value.class, head, also };
});

// The figures a clock on the card already counts, by name: told as the peek comes up, since the next tick changes both.
const { tip: clockTip } = clock;
const counted = new Set(figuresOf(clockTip.value).flatMap(({ label, value }) => (says(value) ? [label] : [])));

// What the marks and lines on its face stand for, the most pressing first, each only where the card cut it short or has more
// behind it.
const notes = computed((): readonly Line[] => {
    const { watch, prompt, warm, cooling, shown: goes } = clock;
    const word = chip.value;
    const line = failure.value;
    const land = landedDelivery(props.agent);
    // A failure's word carries the failure's own tip (standingChip), and a booked message's the clock's: each said once.
    const hint = word?.hint?.title === line?.tip.title || word?.hint?.title === clockTip.value?.title ? undefined : word?.hint;
    const asked = figuresOf(hint);
    const words = unsaid(line?.tip.quote?.trim());
    const place = unsaid(reach.value?.detail);
    const wait = unsaid(watch.value?.text);
    const timed = figuresOf(clockTip.value).filter(({ label }) => !counted.has(label));
    const timer: IconName = goes.value !== undefined ? SELF_START_GLYPHS[goes.value.kind] : prompt.value !== undefined ? `terminal` : watch.value !== undefined ? `eye` : (warm.value?.icon ?? `bolt`);
    return [
        standing.value,
        asked.length === 0 ? undefined : { fact: `asks`, icon: word?.family === true ? `subagents` : word?.icon, ink: word === undefined ? undefined : toneInk(word.variant), figures: asked },
        words === undefined ? undefined : { fact: `failure`, icon: line?.icon, ink: line?.ink, quote: words },
        away.value === undefined || says(away.value.text) ? undefined : { fact: `away`, icon: away.value.icon, ink: `text-muted`, head: away.value.text, also: [away.value.hint] },
        place === undefined
            ? undefined
            : reach.value?.tone === `warning`
              ? { fact: `reach`, icon: `exclamation-triangle` as const, ink: `text-warning`, quote: place }
              : { fact: `reach`, icon: `cloud-upload` as const, ink: `text-faint`, quote: place },
        land === undefined || (says(land.text) && !land.warm)
            ? undefined
            : { fact: `delivery`, icon: land.icon, ink: land.warm ? `text-warning` : `text-muted`, head: unsaid(land.text) ?? land.tip?.title, figures: figuresOf(land.tip) },
        wait === undefined && timed.length === 0 ? undefined : { fact: `clock`, icon: timer, ink: `text-link`, head: unsaid(clockTip.value?.title), quote: wait, figures: timed },
    ].filter((note) => note !== undefined);
});

// Whether everything it asks is approved unseen, and where that comes off.
const autoApprove = computed(() => {
    const mark = autoApproveWorn(props.agent.autoApprove);
    return mark === undefined ? undefined : mark === `inherited` ? t(`agents.autoApprove.inheritedTip`) : t(`agents.autoApprove.ownTip`);
});
const draftAge = computed(() => (props.agent.draftAt === undefined ? undefined : timeAgo(props.agent.draftAt, { days: true })));

// Its own chat holds the whole list; here a taste of it, since nobody can scroll this panel.
const LISTED = 3;
const listed = computed(() => couldDo.value.slice(0, LISTED));

// Opt-in geek metrics, for a card of this box: another box's reading never names it.
const usage = useSessionFigure(() => props.agent.id);
const figures = usePeekFigures(agentOf, reading, { says, riding: () => props.riding === true });
const measured = computed(() => (props.agent.sandboxId === undefined && !sealed.value ? figuresOf(usage.value?.hint) : []));
</script>

<template>
    <div class="flex flex-col gap-1.5 text-2xs leading-snug text-muted empty:hidden" data-peek-body>
        <p v-if="!sealed && !says(title)" class="line-clamp-4 break-words text-xs font-medium text-content" data-peek-title>{{ title }}</p>

        <PeekLine v-for="{ fact, figures: own, ...note } in sealed ? [] : notes" :key="fact" v-bind="note" :data-peek-note="fact">
            <PeekFigures v-if="own !== undefined && own.length > 0" :figures="own" />
        </PeekLine>

        <template v-if="!sealed">
            <PeekLine
                v-for="stamp in stamps"
                :key="stamp.kind"
                :ink="stampTone(stamp, false)"
                :head="stampName(stamp)"
                :also="[stampState(stamp), stamp.own === true ? stampWhere(stamp) : undefined]"
                data-peek-note="checks"
            >
                <template #glyph><StampBadge :kind="stamp.kind" /></template>
                <p v-if="stamp.stale" class="text-warning">{{ t(`agents.stamps.stale`) }}</p>
                <p v-if="stampUnviewed(stamp)" class="text-warning">{{ stampUnviewed(stamp) }}</p>
                <p v-if="stamp.check" class="truncate font-mono text-subtle">{{ stamp.check }}</p>
            </PeekLine>

            <PeekLine v-if="couldDo.length > 0" icon="list-check" ink="text-faint" :head="t(`agents.words.couldDo`)" data-peek-note="couldDo">
                <p v-for="item in listed" :key="item.text" class="line-clamp-2 break-words">{{ item.text }}</p>
                <p v-if="couldDo.length > LISTED" class="text-subtle">+{{ couldDo.length - LISTED }}</p>
            </PeekLine>

            <PeekLine v-if="agent.unsent" icon="pencil" ink="text-link" :head="t(`common.unsentMark.draft`)" :also="[draftAge]" :quote="unsentWords()" data-peek-note="draft" />
            <PeekLine v-if="autoApprove !== undefined" icon="bolt" ink="text-warning" :quote="autoApprove" data-peek-note="autoApprove" />
        </template>

        <PeekFigures v-if="figures.length > 0" :figures="figures" data-peek-figures />
        <PeekFigures v-if="measured.length > 0" :figures="measured" data-peek-usage />
    </div>
</template>
