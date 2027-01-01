<!-- Something that waits on a person and is no chat's (boardAsks.ts), as a card of the board's Attention lane. Its one press
     opens it where it stands: to its source's own card, where that is where it is read, changed and answered (AskWhole.vue), else
     to what is to be read before deciding, over the presses it offers. A person's request and an extension's powers are
     answered on their own pages, which the press opens. A press that is refused says so in its words. -->
<script setup lang="ts">
import type { ViewAskAction } from "@intentic/extension-api";
import { BrandMark, Button, Fold, Icon, Markdown, Notice, ui } from "@intentic/ui";
import { formatAge } from "@intentic/ui/format";
import { isIconName } from "@intentic/ui/icons";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAccessRequests } from "../../client/sandbox/access/accessRequest";
import MarkedText from "../../components/match/MarkedText.vue";
import { here, page } from "../../lib/routes/links";
import CardAsk from "../../parts/fleet/CardAsk.vue";
import { navigation } from "../../workbench/navigation/navigation";
import { useOperation } from "../../workbench/operations/operations";
import type { CardFit } from "../agents/board/view/boardGrid";
import AskWhole from "./AskWhole.vue";
import { askLink, type BoardAsk } from "./boardAsks";

const props = withDefaults(
    defineProps<{
        ask: BoardAsk;
        now: number;
        fit?: CardFit;
        // The board's search, while there is one: marked in what the card shows.
        query?: string;
        matchCase?: boolean;
        // Alone on a page of its own (BoardCardScreen.vue), where it stands open.
        alone?: boolean;
    }>(),
    { fit: `full`, query: ``, matchCase: false, alone: false },
);

const t = useT();
const whole = computed(() => props.fit === `full` || props.fit === `compact`);
const age = computed(() => (props.ask.since === undefined ? undefined : formatAge(props.ask.since, props.now)));
const about = computed(() => [props.ask.kind, props.ask.context].filter((part) => part !== undefined && part !== ``).join(` · `));
const own = computed(() => (props.ask.source === `extension` ? props.ask.ask : undefined));

// Drawn open by its source, which then needs no view of its own to open it in.
const drawnWhole = computed(() => props.ask.source === `extension` && props.ask.entry.source.card !== undefined);
const openView = computed(() => (props.ask.source === `extension` ? props.ask.entry.source.open : undefined));
// Where it is answered in full: its extension's own view, the person's panel, or the extension's powers read whole. One with
// no view opens as this card on a page of its own, which a board too narrow to open it in place leads to.
const goThere = (): void => {
    const { ask } = props;
    if (ask.source === `extension` && openView.value !== undefined) {
        openView.value(ask.ask.id);
        return;
    }
    if (!props.alone) {
        void navigation().push(here(askLink(ask) ?? page.boardCard(`ask:${ask.key}`)));
    }
};
const opened = ref(props.alone);
const reading = computed(() => opened.value && own.value !== undefined && whole.value);
// A slim card has no room to read one in.
const leads = computed(() => own.value === undefined || !whole.value || props.alone);

// The press is the ask's, in the operations ledger: a post going out or hooks starting run as long as they run, so a
// board left mid-press holds it where it is drawn again, and its refusal is still said there.
const pressing = useOperation(() => `asks/${props.ask.key}`);
const run = (tag: string, task: () => Promise<void>): void =>
    void pressing.run({ what: `${tag}: ${props.ask.title}`, tag, failed: t(`agents.asks.pressFailed`), quiet: true, task });

// At most three, the yes first: the API's promise, held here rather than trusted. Drawn the other way round, the bright
// answer last at the row's end, as every card's answers stand.
const presses = computed(() =>
    (own.value?.actions ?? [])
        .slice(0, 3)
        .map((action) => ({ action, icon: action.icon !== undefined && isIconName(action.icon) ? action.icon : undefined }))
        .toReversed(),
);
const press = (action: ViewAskAction): void => run(action.label, async () => void (await action.run()));

// Dismissing a person's request answers it with nothing.
const { dismiss } = useAccessRequests(false);
const dismissRequest = (): void => {
    const { ask } = props;
    if (ask.source === `access`) {
        run(t(`ui.action.dismiss`), async () => void (await dismiss(ask.request.email)));
    }
};
</script>

<template>
    <div
        class="session-card session-card-attention flex w-full cursor-default flex-col rounded-2xl border text-left"
        :class="fit === `tile` ? `items-center p-2` : whole ? `px-4 py-3.5` : `p-3`"
        data-fit-unit
        data-board-ask-card
        role="group"
        :aria-label="ask.title"
    >
        <button v-if="fit === `tile`" type="button" :class="ui.iconButton()" :aria-label="`${ask.title} · ${about}`" v-tooltip.right="`${ask.title} · ${about}`" @click="goThere">
            <Icon :name="ask.icon" :class="ask.broken ? `text-danger` : `text-warning`" />
        </button>
        <Fold v-else v-slot="{ press: turn }" :open="reading" :body="`flex min-w-0 flex-col ${whole ? `gap-1.5` : `gap-2`}`" @update:open="opened = !opened">
            <button v-bind="leads ? { type: `button`, onClick: goThere } : turn" class="group/ask flex w-full min-w-0 items-start gap-2.5 text-left">
                <span class="flex h-5.5 w-4.5 shrink-0 items-center justify-center">
                    <BrandMark v-if="ask.logo" :size="16" :name="ask.kind" :logo="ask.logo" />
                    <Icon v-else :name="ask.icon" class="text-base" :class="ask.broken ? `text-danger` : `text-warning`" />
                </span>
                <span class="my-[calc((var(--spacing)*5.5-1lh)/2)] line-clamp-2 min-w-0 flex-1 break-words text-[0.8125rem] font-semibold leading-snug text-content underline-offset-2 group-hover/ask:underline"
                    ><MarkedText :text="ask.title" :needle="query" :match-case="matchCase"
                /></span>
                <span v-if="age" class="shrink-0 text-2xs leading-5.5 tabular-nums text-muted">{{ age }}</span>
            </button>
            <!-- Its presses beside what it is, as on an agent's card, and under it where the card is too narrow for both. Each a row
                 of the fold, so the line stays as they go. -->
            <div class="flex flex-wrap items-center gap-2" :class="whole ? `pl-7` : ``" data-fold-rows>
                <span class="min-w-32 flex-1 truncate text-2xs text-muted" v-tooltip.top.overflow="about"><MarkedText :text="about" :needle="query" :match-case="matchCase" /></span>
                <span v-if="!reading" class="ml-auto flex items-center gap-2">
                    <Button v-if="ask.source === `access`" size="small" thumb tier="quiet" :disabled="pressing.busy.value" @click="dismissRequest">{{ t(`ui.action.dismiss`) }}</Button>
                    <CardAsk :verb="t(`agents.asks.review`)" @open="leads ? goThere() : turn.onClick()" />
                </span>
            </div>
            <div v-if="reading && drawnWhole && ask.source === `extension`" class="min-w-0 pl-7"><AskWhole :entry="ask.entry" :id="ask.ask.id" /></div>
            <template v-else-if="own && reading">
                <div v-if="own.body || own.note" class="flex min-w-0 flex-col gap-2 pl-7">
                    <!-- The thing itself, as its words will go out: kept whole, clamped by height rather than cut. -->
                    <div v-if="own.body" class="ui-softscroll max-h-80 select-text overflow-y-auto text-xs leading-relaxed text-content">
                        <Markdown v-if="own.bodyFormat === `markdown`" :source="own.body" class="chat-markdown chat-markdown-compact" />
                        <p v-else class="whitespace-pre-wrap break-words">{{ own.body }}</p>
                    </div>
                    <Notice v-if="ask.broken && own.note" tone="danger" size="sm">{{ own.note }}</Notice>
                    <span v-else-if="own.note" class="text-2xs text-subtle">{{ own.note }}</span>
                </div>
                <div class="flex flex-wrap items-center justify-end gap-2 pl-7">
                    <button v-if="openView" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `mr-auto`)" @click="goThere">{{ t(`agents.asks.openWhole`) }}</button>
                    <Button
                        v-for="{ action, icon } in presses"
                        :key="action.label"
                        size="small"
                        thumb
                        :tier="action.tone === `primary` ? `accent` : `quiet`"
                        :tone="action.tone === `danger` ? `danger` : undefined"
                        :disabled="pressing.busy.value"
                        @click="press(action)"
                    >
                        <Icon v-if="icon" :name="icon" />{{ action.label }}
                    </Button>
                </div>
            </template>
            <Notice v-if="pressing.failure.value" :of="pressing.failure.value" size="sm" />
        </Fold>
    </div>
</template>
