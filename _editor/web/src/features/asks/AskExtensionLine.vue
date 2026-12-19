<!-- An extension's ask (api.asks) on the Asks page: folded to its line, or opened as a card with what to read before deciding, the presses it offers in place, and its title going to where it is handled in depth. A press that throws says so under the presses, in its own words. -->
<script setup lang="ts">
import type { ViewAskAction } from "@intentic/extension-api";
import { BrandMark, Button, Markdown, Notice, timeAgo } from "@intentic/ui";
import { isIconName } from "@intentic/ui/icons";
import { useT } from "@intentic/ui/i18n";
import { computed, provide } from "vue";
import ChatCard, { CARD_HEADER_TAIL, CARD_TITLE_PRESS } from "../../components/ChatCard.vue";
import { useOperation } from "../../workbench/operations/operations";
import ChatDockRow from "../chat/panel/dock/ChatDockRow.vue";
import AskFold, { ASK_FOLD } from "./AskFold.vue";
import type { AskItem } from "./asksList";

const t = useT();

const props = defineProps<{ item: Extract<AskItem, { source: `extension` }>; open: boolean; now: number; label: string }>();
const emit = defineEmits<{ toggle: [] }>();

const age = computed(() => (props.item.since === undefined ? undefined : timeAgo(props.item.since, { now: props.now, days: true })));

// At most three, the yes first: the API's promise, held here rather than trusted. Drawn the other way round, the bright
// answer last at the row's end, as every card's answers stand (ChatCard).
const presses = computed(() =>
    (props.item.ask.actions ?? [])
        .slice(0, 3)
        .map((action) => ({ action, icon: action.icon !== undefined && isIconName(action.icon) ? action.icon : undefined }))
        .toReversed(),
);

// The press is the ask's, in the operations ledger: a post going out or hooks starting run as long as they run, so
// leaving the page mid-press keeps it held where it is drawn again, and its refusal is still said there.
const pressing = useOperation(() => `asks/${props.item.key}`);
const press = async (action: ViewAskAction): Promise<void> => {
    await pressing.run({
        what: `${action.label}: ${props.item.title}`,
        tag: action.label,
        failed: t(`asks.pressFailed`),
        quiet: true,
        task: () => action.run(),
    });
};
const openThere = (): void => props.item.entry.source.open(props.item.ask.id);

provide(ASK_FOLD, () => emit(`toggle`));
provide(
    CARD_HEADER_TAIL,
    computed(() => AskFold),
);
provide(
    CARD_TITLE_PRESS,
    computed(() => ({ label: t(`asks.openIn`, { view: props.label }), press: openThere, kind: props.item.kind })),
);
</script>

<template>
    <div v-if="open" data-ask-body :data-dock-tone="item.broken ? `danger` : `ask`" class="chat-dock-row [&_.chat-card]:overflow-clip">
        <ChatCard :icon="item.icon" :icon-class="item.broken ? `text-danger` : `text-accent`" :title="item.title" prose>
            <div class="chat-card-body flex flex-col gap-2">
                <span v-if="item.context" class="text-2xs text-muted">{{ item.context }}</span>
                <!-- The thing itself, as its words will go out: kept whole, clamped by height rather than cut. -->
                <div v-if="item.ask.body" class="ui-softscroll max-h-80 overflow-y-auto text-xs leading-relaxed text-content">
                    <Markdown v-if="item.ask.bodyFormat === `markdown`" :source="item.ask.body" />
                    <p v-else class="whitespace-pre-wrap break-words">{{ item.ask.body }}</p>
                </div>
                <Notice v-if="item.broken && item.ask.note" tone="danger" size="sm">{{ item.ask.note }}</Notice>
                <span v-else-if="item.ask.note" class="text-2xs text-subtle">{{ item.ask.note }}</span>
                <Notice v-if="pressing.failure.value" :of="pressing.failure.value" size="sm" />
            </div>
            <template v-if="presses.length > 0" #actions>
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
            </template>
        </ChatCard>
    </div>
    <ChatDockRow
        v-else
        :icon="item.icon"
        :tone="item.broken ? `danger` : `ask`"
        :kind="item.kind"
        :title="item.title"
        :opens="t(`asks.review`)"
        :data-ask-line="item.key"
        @open="emit(`toggle`)"
    >
        <template v-if="item.logo" #mark><BrandMark :size="16" :name="item.kind ?? item.title" :logo="item.logo" /></template>
        <template v-if="age" #meta>{{ age }}</template>
        <template v-if="item.context" #detail
            ><span class="block truncate">{{ item.context }}</span></template
        >
    </ChatDockRow>
</template>
