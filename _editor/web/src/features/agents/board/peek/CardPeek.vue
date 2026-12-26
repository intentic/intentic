<!-- A CARD, IN WHOLE WORDS: what the board's peek says beside the card the pointer rests on. The card keeps its marks and its
     cut-short words, and this holds what each of them stands for, in one order on every card, so the eye learns where a fact
     is. Nothing here is a press: the panel lets the pointer through to the board under it (BoardPeek). -->
<script setup lang="ts">
import { formatElapsed, SectionHeader, toneInk } from "@intentic/ui";
import type { IconName, Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import CommandPlace from "../../../../components/card/CommandPlace.vue";
import ChatCommandBlock from "../../../../components/ChatCommandBlock.vue";
import type { FamilyChip } from "../../../../models/agent-status/agentStatus-chips";
import { activityIcon } from "../../../../models/agent-status/agentStatus-meta";
import { stampName, stampState, stampTone, stampUnviewed, stampWhere } from "../../../../models/fleet/board/stamps";
import { answerableAsk } from "../../../../models/fleet/presses/boardAnswer";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import StampBadge from "../../../../parts/fleet/StampBadge.vue";
import { landedDelivery } from "../../fleet/agentStatus-land";
import { useSessionFigure } from "../../metrics/sessionFigure";
import { useCardReading } from "../cards/cardReading";
import { usePeekRows } from "./peekFacts";
import PeekFact from "./PeekFact.vue";
import PeekNote from "./PeekNote.vue";

const props = defineProps<{
    agent: FleetAgent;
    call?: FamilyChip | undefined;
    // The mark the pointer is on, which lights what it stands for.
    fact: string | undefined;
}>();

const t = useT();
const agentOf = (): FleetAgent => props.agent;
const reading = useCardReading(agentOf, () => props.call);
const { title, chip, meta, working, clock, activityText, failure, away, reach, stamps, couldDo } = reading;
const { now, when, tip: clockTip, watch } = clock;
const rows = usePeekRows(agentOf, reading);
const lit = (...facts: readonly string[]): boolean => props.fact !== undefined && facts.includes(props.fact);
const LIT = `bg-content/10`;

// How it stands, in a line under its title: what it is doing while it works, else the corner's word. "New" and "Updated"
// say that there is news and not how the turn ended, so there the ending is said as well.
interface Standing {
    readonly icon: IconName;
    readonly ink: string;
    readonly dot?: boolean;
    readonly label: string;
    readonly also: readonly (string | undefined)[];
}
// Kept on one line: a time broken after its minutes reads as another figure.
const elapsed = computed(() => (props.agent.startedAt === undefined ? undefined : formatElapsed((now.value - props.agent.startedAt) / 1000).replaceAll(` `, `\u00a0`)));
const doing = computed(() => activityText.value ?? t(`ui.status.working`));
const standing = computed((): Standing => {
    const word = chip.value;
    const news = word?.variant === `primary`;
    // What it waits on the reader for outranks what it is doing meanwhile, which outranks there being news.
    if (word !== undefined && !(news && working.value)) {
        const also = working.value ? [doing.value, elapsed.value] : [news ? meta.value.label : undefined, when.value];
        return { icon: word.icon ?? `circle-fill`, ink: toneInk(word.variant), dot: word.icon === undefined, label: word.label, also };
    }
    if (working.value) {
        return { icon: activityIcon(props.agent.activity?.tool), ink: `text-link`, label: doing.value, also: [elapsed.value] };
    }
    return { icon: meta.value.icon, ink: meta.value.class, label: meta.value.label, also: [when.value] };
});
const beside = computed(() => standing.value.also.filter((words) => words !== undefined && words !== standing.value.label));

// What the lines and clocks on its face stand for, the most pressing first. A line naming the word already in the standing
// says only what is under it.
interface Note {
    readonly fact: string;
    readonly tip: Tip;
    readonly text?: string | undefined;
}
const notes = computed((): readonly Note[] => {
    const reached = reach.value;
    const each: readonly (Omit<Note, `tip`> & { readonly tip: Tip | undefined })[] = [
        { fact: `failure`, tip: failure.value?.tip },
        // A failure's word carries the failure's own tip (standingChip), said once.
        { fact: `standing`, tip: chip.value?.hint?.title === failure.value?.tip.title ? undefined : chip.value?.hint },
        { fact: `away`, tip: away.value?.tip },
        { fact: `reach`, tip: reached === undefined ? undefined : { title: t(`agents.peek.reach`), tone: reached.tone === `warning` ? `warning` : undefined }, text: reached?.detail },
        { fact: `delivery`, tip: landedDelivery(props.agent)?.tip },
        // What a watch waits for is its own words, cut short on the card's line.
        { fact: `clock`, tip: clockTip.value, text: watch.value?.text },
    ];
    return each.flatMap(({ tip, ...note }) => (tip === undefined ? [] : [{ ...note, tip }]));
});

// The command a permission is about, drawn as the chat draws it: nobody should have to allow one they have not seen.
const { canReview } = useTier();
const program = computed(() => (canReview.value ? answerableAsk(props.agent)?.program : undefined));
const askLine = computed(() => answerableAsk(props.agent)?.ask ?? ``);

// Opt-in geek metrics, for a card of this box: another box's reading never names it.
const figure = useSessionFigure(() => props.agent.id);
const usage = computed((): Tip | undefined => (props.agent.sandboxId === undefined && figure.value !== undefined ? { ...figure.value.hint, note: undefined } : undefined));

// What fits a panel nobody can scroll.
const LISTED = 6;
const listed = computed(() => couldDo.value.slice(0, LISTED));
</script>

<template>
    <div class="flex flex-col gap-2 text-2xs text-muted">
        <header class="flex flex-col gap-0.5">
            <p class="line-clamp-4 break-words text-xs font-semibold leading-snug text-content" data-peek-title>{{ title }}</p>
            <p class="-mx-1.5 flex items-start gap-1.5 rounded-md px-1.5 py-0.5 transition-colors" :class="lit(`standing`, `when`) ? LIT : ``" data-peek-standing>
                <span class="flex h-lh w-3 shrink-0 items-center justify-center" :class="standing.ink"><Icon :name="standing.icon" :class="standing.dot ? `text-[0.45rem]` : `text-2xs`" /></span>
                <span class="min-w-0 break-words"><span class="font-medium text-content">{{ standing.label }}</span><template v-for="words in beside" :key="words"> · {{ words }}</template></span>
            </p>
        </header>

        <div v-if="notes.length > 0" class="flex flex-col gap-1">
            <PeekNote v-for="note in notes" :key="note.fact" :tip="note.tip" :text="note.text" :bare="note.tip.title === standing.label" :lit="lit(note.fact)" :data-peek-note="note.fact" />
        </div>

        <div v-if="program !== undefined" class="flex flex-col gap-2" data-command-peek>
            <p v-if="askLine !== ``" class="break-words text-content">{{ askLine }}</p>
            <CommandPlace :cwd="program.cwd" :environment="program.in" />
            <ChatCommandBlock :program="program" still />
        </div>

        <dl v-if="rows.length > 0" class="flex flex-col border-t border-line-subtle pt-1.5" data-peek-facts>
            <PeekFact v-for="row in rows" :key="`${row.fact}:${row.label}`" :label="row.label" :mono="row.mono" :lit="lit(row.fact)" :data-peek-fact="row.fact">
                <template v-for="(word, at) in row.words" :key="at"
                    ><span v-if="word.aside" class="text-subtle"> · {{ word.text }}</span
                    ><span v-else :class="word.tone === undefined ? `` : [toneInk(word.tone), `tabular-nums`]">{{ at > 0 ? ` ${word.text}` : word.text }}</span></template
                >
            </PeekFact>
        </dl>

        <PeekNote v-if="usage !== undefined" :tip="usage" :lit="lit(`usage`)" data-peek-note="usage" />

        <section v-if="stamps.length > 0" class="flex flex-col border-t border-line-subtle pt-2" data-peek-checks>
            <SectionHeader :label="t(`agents.stamps.heading`)" density="dense" class="mb-0.5" />
            <div v-for="stamp in stamps" :key="stamp.kind" class="-mx-1.5 flex items-start gap-1.5 rounded-md px-1.5 py-0.5 transition-colors" :class="lit(`checks`) ? LIT : ``">
                <span class="flex h-lh shrink-0 items-center text-xs" :class="stampTone(stamp, false)"><StampBadge :kind="stamp.kind" /></span>
                <div class="flex min-w-0 flex-1 flex-col">
                    <p class="break-words">
                        <span class="font-medium text-content">{{ stampName(stamp) }}</span> · {{ stampState(stamp)
                        }}<span v-if="stampWhere(stamp)" class="text-subtle"> · {{ stampWhere(stamp) }}</span
                        ><span v-if="stamp.stale" class="text-warning"> · {{ t(`agents.stamps.stale`) }}</span>
                    </p>
                    <p v-if="stamp.check" class="line-clamp-2 break-all font-mono text-subtle">{{ stamp.check }}</p>
                    <p v-if="stampUnviewed(stamp)" class="text-warning">{{ stampUnviewed(stamp) }}</p>
                </div>
            </div>
        </section>

        <section v-if="couldDo.length > 0" class="flex flex-col border-t border-line-subtle pt-2" data-peek-could-do>
            <SectionHeader :label="t(`agents.words.couldDo`)" density="dense" class="mb-0.5" />
            <ul class="-mx-1.5 flex flex-col gap-0.5 rounded-md px-1.5 py-0.5 transition-colors" :class="lit(`couldDo`) ? LIT : ``">
                <li v-for="item in listed" :key="item.text" class="line-clamp-2 break-words">{{ item.text }}</li>
                <li v-if="couldDo.length > LISTED" class="text-subtle">+{{ couldDo.length - LISTED }}</li>
            </ul>
        </section>
    </div>
</template>
