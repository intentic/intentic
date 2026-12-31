<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { useNow } from "@intentic/ui/async";
import { computed } from "vue";
import AgentCardDate from "./AgentCardDate.vue";
import MatchEvidence from "../../components/match/MatchEvidence.vue";
import { markSegments } from "../../lib/markSegments";
import { inProcess, type TrayChild } from "../../models/fleet/board/childFold";
import { childLook } from "../../models/fleet/board/childLook";
import type { ChildFind } from "../../models/fleet/board/childRows";
import { childSubject, vPeek } from "../../models/fleet/board/peek";
import { formatElapsed, StatusBadge, toneInk } from "@intentic/ui";
import RunFacts from "./RunFacts.vue";
import SessionTitle from "./SessionTitle.vue";
import { titleWords } from "../../models/agent-status/titleWords";
import { useT } from "@intentic/ui/i18n";
import { accountName } from "../../models/providers/accountName";
import { unreadBadge } from "../../models/agent-status/agentStatus-chips";
import { agentDisplayTitle } from "../../models/agent-status/agentStatus-meta";
import { SELF_START_GLYPHS, selfStart, selfStartTicks, selfStartTip } from "../../models/agent-status/agentStatus-clock";
import { sandboxNow } from "../../models/agent-status/sandboxClock";

// One child riding under its parent's card (childFold), on one line: its title, what it runs on (RunFacts), and at its
// end how it stands, as a session's card says it there: its clock in the working ink while it works, its ask in the
// card's own tag when it asks what only the reader can give (its one press opens its chat, where the ask is answered),
// else its glyph beside when it settled. What it runs on is the model and tier a reader otherwise could not tell from
// its parent's (its kind or provider is only the title's hover, childLook), always named, so a tray of children stays a
// line apiece without hiding which model each runs. Everything else — the branch, the cost, the diff — is its own chat's
// to say, one press away. Either kind of child draws here, from one reading (childLook): a subagent its parent's runtime ran
// in-process has no chat of its own, so its press shows its transcript in its parent's, and it has no review or menu.

const props = defineProps<{
    child: TrayChild;
    // Its chat is on screen, as a card's `selected` means it.
    selected: boolean;
    // The provider the card above it runs on: a child named only when it runs on another one.
    provider: AgentProvider;
    needle: string;
    matchCase: boolean;
    // The surface drawing it offers a conversation's row a menu of its own; without one the browser's stays.
    menus: boolean;
    // The surface raises one peek for the row, from the standing at its end (childRows.ts), which says all it would hint at.
    peeks?: boolean;
    // Steps in under the row of the rider that started it (childFold.TrayLine), each drawn as a guide in the indent.
    depth?: number;
    // The rider that started it, when that is not the card it rides: named after its title ("via …") where `via` says
    // no step shows it, and to a screen reader alone where its row sits a step in under the starter's.
    starter?: string;
    via?: boolean;
    // Set while the surface is a query's results: the row then says why it matched, and not what it runs on, as the card
    // above it does (AgentCard's search face).
    found?: ChildFind;
    // Its ending is news the reader has not opened (childFold.TrayState): the card's corner lets go of it once the card is
    // opened, so the row says it until it is read itself.
    news?: boolean;
}>();
const emit = defineEmits<{ open: [event: MouseEvent]; review: []; menu: [event: MouseEvent] }>();

const t = useT();
const look = computed(() => childLook(props.child, props.provider));
const peeked = () => childSubject(props.child, props.provider);
// A spawned child, the only kind that can go again by itself: an in-process one ends with its parent's turn.
const spawned = computed(() => (inProcess(props.child) ? undefined : props.child));
// Ticks each second only while it works, its clock counting seconds; twice a minute while it counts to when it goes again,
// said in whole minutes or a time of day ("⟳ in 27m"). Settled dates follow their own minute-rate leaf.
const working = useNow(() => look.value.working);
const counting = useNow(() => !look.value.working && spawned.value !== undefined && selfStartTicks(spawned.value), 30_000);
const now = computed(() => sandboxNow(look.value.working ? working.value : counting.value));
// WHEN IT GOES AGAIN BY ITSELF, in the date's seat, as the card's own closing row says it (agentStatus-clock.selfStart):
// a held turn's re-run ("⟳ in 27m"), a move, a booked send, or when a spent allowance is back. Its age said "4h" beside a
// clock under a parent sitting in Active, and the hover was the refusal's sentence from when it was refused ("renews in
// about 5h", true five hours earlier), so a tray of children booked to re-run read as stalled (2026-12-04, mill-a9kv's
// judges). Not while it works, whose clock speaks, nor in the archive, where nothing goes by itself.
const goes = computed(() => {
    const child = spawned.value;
    return child === undefined || look.value.working || child.archivedAt !== undefined
        ? undefined
        : selfStart(child, now.value, { accountOf: (id) => accountName(child.provider, id) });
});
const goesTip = computed(() => (goes.value === undefined || spawned.value === undefined ? undefined : selfStartTip(goes.value, now.value, spawned.value.provider)));
// Where it runs, when that is another machine: the board card's own fact.
const runner = computed(() => look.value.runner);
const marked = (title: string) => markSegments(title, props.matchCase ? props.needle : props.needle.toLowerCase(), props.matchCase);
// A review found by its own title shows it whole: its row is named by its kind (childLook), which would leave the word out.
const titleRuns = computed(() => {
    const runs = marked(look.value.title);
    const own = props.found === undefined || props.found.idMatch !== undefined || props.found.snippet !== undefined ? undefined : spawned.value;
    return own === undefined || runs.some((run) => run.hit) ? runs : marked(agentDisplayTitle(own));
});
// Its title's short form, unless the row is a result, which shows the words it was found by.
const shortTitle = computed(() => (props.found === undefined && props.needle === `` ? titleWords(spawned.value, look.value.title) : undefined));
// Where no peek speaks for the row, a title drawn short is said whole on its hover, over what the hover says anyway.
const titleHint = computed(() =>
    shortTitle.value === undefined
        ? look.value.titleHint
        : { title: look.value.title, ...(look.value.titleHint === undefined ? {} : { note: look.value.titleHint.title }) },
);
// A row steps back once it settles, unless its ending is news.
const quiet = computed(() => look.value.quiet && unread.value === undefined);
// A fresh session's word: the reader's own ask, what its review found, or both.
const freshWords = computed(() => {
    const fresh = look.value.fresh;
    return fresh === undefined ? `` : [fresh.label, fresh.result].filter((words) => words !== undefined).join(` · `);
});
// "New" or "Updated", as a card's corner says it.
const unread = computed(() => (props.news === true && spawned.value !== undefined ? unreadBadge(spawned.value)?.label : undefined));
// A settled row's mark: how it stands, whose seat news takes until it is read, as in a card's corner, where the title has no
// room to give a second one. The dot is what a card with no room for the word wears (CardStanding).
const mark = computed(() => {
    const { icon, spin, label, class: ink } = look.value.glyph;
    return unread.value === undefined
        ? { icon, spin, label, ink }
        : { icon: `circle-fill` as const, spin: false, label: `${unread.value}, ${label}`, ink: toneInk(`primary`) };
});
// A conversation's own presses; an in-process subagent's row leaves the browser's menu alone, having none of its own.
const review = (): void => {
    if (!inProcess(props.child)) {
        emit(`review`);
    }
};
const menu = (event: MouseEvent): void => {
    if (inProcess(props.child) || !props.menus) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    emit(`menu`, event);
};
</script>

<template>
    <button
        type="button"
        class="child-row ui-row-select @container flex w-full min-w-0 flex-col rounded-md px-2 text-left"
        :class="{ 'ui-row-select-on': selected }"
        v-peek="peeks === true ? peeked : undefined"
        @click="emit(`open`, $event)"
        @dblclick="review"
        @contextmenu="menu"
    >
        <span class="flex min-h-7 w-full min-w-0 items-center gap-2 max-md:min-h-10">
            <!-- One guide per step in, under the text of the row above it, so a starter's rows hang off one line. -->
            <span v-for="step in depth ?? 0" :key="step" aria-hidden="true" class="ml-1 w-px shrink-0 self-stretch bg-content/15" data-nest-guide />
            <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
                <!-- A result's title takes a second line, as its card's does: the word it was found by may stand past the cut. -->
                <span class="min-w-0 text-xs" :class="[quiet ? 'text-muted' : 'text-content', found === undefined ? 'truncate' : 'line-clamp-2 py-1', shortTitle && '-mb-0.5 pb-0.5 font-medium']" v-tooltip.top="titleHint" data-select-title>
                    <SessionTitle :title="look.title" :words="shortTitle" :quiet="quiet">
                        <span v-for="(run, at) in titleRuns" :key="at" :class="run.hit ? 'rounded-sm bg-primary-600/30 text-content' : ''">{{ run.text }}</span>
                    </SessionTitle>
                </span>
                <!-- Who started it, when its card did not: the title gives way first, so the starter stays readable. -->
                <span
                    v-if="starter !== undefined"
                    :class="via ? 'max-w-2/5 shrink-0 truncate text-2xs text-subtle' : 'sr-only'"
                    v-tooltip.top="via ? { title: t(`agents.childRows.viaTitle`), rows: [{ label: t(`agents.childRows.parent`, {}, 1), value: starter }] } : undefined"
                    data-via
                    >{{ ` ${t(`agents.childRows.via`, { title: starter })}` }}</span
                >
            </span>
            <!-- A fresh session on the parent's work: what its review found, or that it is the reader's own ask (its kind titles a
                 review's or a test's row already), told apart from a child the parent spawned. -->
            <StatusBadge
                v-if="look.fresh !== undefined && freshWords !== ``"
                :variant="look.fresh.tone"
                :icon="look.fresh.icon"
                size="xs"
                :label="freshWords"
                class="shrink-0"
                v-tooltip.top="{ title: t(`agents.childRows.freshTitle`), note: t(`agents.childRows.kindTip`) }"
                data-fresh-kind
            />
            <!-- Right of the title; the title gives way first. The ladder and the clock keep fixed widths, so the model names,
                 ladders and clocks of a tray's rows end on one edge rather than each hugging its own title. Under a compact board
                 card's 13rem the row keeps its title and standing, which the model and ladder had squeezed to nothing. -->
            <span v-if="look.run !== undefined && found === undefined" class="hidden shrink-0 items-center text-2xs text-subtle @[13rem]:flex">
                <RunFacts :run="look.run" columns />
            </span>
            <span
                v-if="runner !== undefined && found === undefined"
                class="flex shrink-0 items-center gap-1 text-2xs text-subtle @md:w-16"
                v-tooltip.top="{ title: t(`agents.agentCard.runner`), rows: [{ label: t(`agents.agentCard.machine`), value: runner }] }"
            >
                <Icon name="desktop" class="shrink-0" />
                <span class="hidden min-w-0 truncate @md:inline">{{ runner }}</span>
            </span>
            <!-- The card's own tag for an ask, so the reader meets the same word here as on any card that asks. -->
            <StatusBadge v-if="look.ask !== undefined" variant="warning" loud size="xs" :label="look.ask" class="shrink-0" data-peek-at="facts" />
            <!-- Its standing, at the row's end as on a session's card: a working child's clock in the working ink, else its glyph
                 beside when it settled, so no column of glyphs takes the title's room on the left. -->
            <span
                v-if="look.working && look.since !== undefined"
                role="img"
                :aria-label="look.glyph.label"
                v-tooltip.top="look.doing"
                data-peek-at="facts"
                class="min-w-12 shrink-0 text-right text-2xs font-medium tabular-nums text-link"
                >{{ formatElapsed((now - look.since) / 1000, { units: 1 }) }}</span
            >
            <!-- When it goes again by itself, in the glyph and the date's seat: what goes, and when. -->
            <span
                v-else-if="look.ask === undefined && goes !== undefined"
                class="flex min-w-12 shrink-0 items-center justify-end gap-1 text-2xs text-subtle tabular-nums"
                v-tooltip.top="goesTip"
                data-goes
                data-peek-at="facts"
            >
                <Icon :name="SELF_START_GLYPHS[goes.kind]" role="img" :aria-label="look.glyph.label" class="shrink-0 text-2xs" />
                <span class="max-w-32 truncate">{{ goes.text }}</span>
            </span>
            <span v-else-if="look.ask === undefined" class="flex min-w-12 shrink-0 items-center justify-end gap-1.5 text-2xs text-subtle" data-peek-at="facts">
                <Icon
                    :name="mark.icon"
                    :spin="mark.spin"
                    role="img"
                    :aria-label="mark.label"
                    v-tooltip.top="look.hint"
                    class="shrink-0 text-2xs"
                    :class="mark.ink"
                    :data-unread="unread === undefined ? undefined : ``"
                />
                <AgentCardDate v-if="look.at > 0" :at="look.at" />
            </span>
        </span>
        <MatchEvidence
            v-if="found !== undefined"
            :id-match="found.idMatch"
            :snippet="found.snippet"
            :needle="matchCase ? needle : needle.toLowerCase()"
            :match-case="matchCase"
            :lines="1"
            class="w-full pb-1.5"
        />
    </button>
</template>
