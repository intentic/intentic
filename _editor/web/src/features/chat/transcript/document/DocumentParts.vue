<!-- THE PARTS OF A DOCUMENT AN AGENT SHOWED (typed-document.ts), each drawn by a control of this app's own. Every kind there is
     has its branch here; the writer says what a thing is, and how it looks is decided on this side alone. -->
<script setup lang="ts">
import type { AppPart, DOCUMENT_STEP_STATES, DocumentPartOf } from "@intentic/sandbox-contract/text/typed-document";
import { BarChart, Button, DisclosureRow, Icon, LineChart, Markdown, MarkdownFigure, Notice, type NoticeTone, StatStrip } from "@intentic/ui";
import type { DagFigure } from "@intentic/ui/markdown";
import { useT } from "@intentic/ui/i18n";
import { reactive } from "vue";
import AppFields from "./app/AppFields.vue";
import DocumentTable from "./DocumentTable.vue";
import { useDocument } from "./documentSeam";

const { parts } = defineProps<{ parts: readonly AppPart[] }>();

const t = useT();
const seam = useDocument();
const { says, look, controls } = seam;

const TONES: Readonly<Record<DocumentPartOf<"notice">["tone"], NoticeTone>> = { info: `info`, good: `success`, warning: `warning`, bad: `danger` };
const STEPS = {
    done: { icon: `check-circle`, ink: `text-success` },
    doing: { icon: `circle-half`, ink: `text-info` },
    todo: { icon: `circle`, ink: `text-subtle` },
    failed: { icon: `exclamation-circle`, ink: `text-danger` },
} as const satisfies Readonly<Record<(typeof DOCUMENT_STEP_STATES)[number], object>>;
const figureOf = ({ title, direction, nodes, edges }: DocumentPartOf<"graph">): DagFigure => ({
    kind: `dag`,
    direction: direction ?? `LR`,
    nodes: nodes.map(({ id, label, note }) => ({ id, label, ...(note === undefined ? {} : { note }) })),
    edges: edges.map(({ from, to, dashed }) => ({ from, to, dashed: dashed === true })),
    ...(title === undefined ? {} : { title }),
});

/** Which folds stand as their reader left them, by place; the others as they were written. */
const folds = reactive(new Map<number, boolean>());
</script>

<template>
    <template v-for="(part, at) in parts" :key="at">
        <Markdown v-if="part.kind === `text`" :source="part.markdown" :decorate="seam.decorate" class="chat-markdown min-w-0" />
        <StatStrip v-else-if="part.kind === `stats`" :items="part.items" class="my-0!" />
        <BarChart v-else-if="part.kind === `bars`" :items="part.items" :title="part.title" class="my-0!" />
        <LineChart v-else-if="part.kind === `lines`" :x="part.x" :series="part.series" :title="part.title" :unit="part.unit" />
        <DocumentTable v-else-if="part.kind === `table`" :table="part" />
        <dl v-else-if="part.kind === `facts`" class="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-xs">
            <template v-for="(item, nth) in part.items" :key="nth">
                <dt class="text-muted">{{ item.name }}</dt>
                <dd class="wrap-anywhere text-content">{{ item.value }}</dd>
            </template>
        </dl>
        <ol v-else-if="part.kind === `steps`" class="flex flex-col gap-2 text-xs">
            <li v-for="(step, nth) in part.items" :key="nth" class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2">
                <Icon :name="STEPS[step.state].icon" :class="STEPS[step.state].ink" :aria-label="t(`chat.documents.step.${step.state}`)" />
                <span :class="step.state === `todo` ? `text-muted` : `text-content`">{{ step.title }}</span>
                <span v-if="step.note !== undefined" class="col-start-2 text-2xs text-muted">{{ step.note }}</span>
            </li>
        </ol>
        <Notice v-else-if="part.kind === `notice`" :tone="TONES[part.tone]" role="note">{{ part.text }}</Notice>
        <figure v-else-if="part.kind === `picture`" class="flex min-w-0 flex-col items-start gap-1.5">
            <button v-if="part.src !== ``" type="button" class="max-w-full cursor-zoom-in" @click="look(part.src)">
                <img :src="part.src" :alt="part.alt" class="block h-auto max-w-full rounded-md" />
            </button>
            <span v-else class="text-xs text-muted">{{ part.alt }}</span>
            <figcaption v-if="part.caption !== undefined" class="text-2xs text-muted">{{ part.caption }}</figcaption>
        </figure>
        <MarkdownFigure v-else-if="part.kind === `graph`" :figure="figureOf(part)" class="my-0!" />
        <!-- As many as fit side by side, one under another where none do. -->
        <div v-else-if="part.kind === `columns`" class="flex flex-wrap gap-x-8 gap-y-5">
            <div v-for="(column, nth) in part.columns" :key="nth" class="flex min-w-0 flex-[1_1_15rem] flex-col gap-5">
                <DocumentParts :parts="column" />
            </div>
        </div>
        <DisclosureRow
            v-else-if="part.kind === `fold`"
            :title="part.title"
            :open="folds.get(at) ?? part.open === true"
            body="drawer"
            density="dense"
            class="-mx-2.5 overflow-clip rounded-lg"
            @update:open="folds.set(at, $event)"
        >
            <template #below>
                <div class="flex min-w-0 flex-col gap-5"><DocumentParts :parts="part.parts" /></div>
            </template>
        </DisclosureRow>
        <AppFields v-else-if="part.kind === `fields`" :items="part.items" />
        <div v-else-if="part.kind === `buttons`" class="flex flex-wrap gap-2">
            <Button
                v-for="item in part.items"
                :key="item.id"
                :tier="item.main ? `accent` : `boring`"
                size="small"
                :label="item.label"
                :disabled="item.off === true || controls?.isRunning() !== true"
                @click="controls?.press(item.id)"
            />
        </div>
        <div v-else-if="says !== undefined" class="flex flex-wrap gap-2">
            <Button v-for="(item, nth) in part.items" :key="nth" tier="boring" size="small" :label="item.label" @click="says(item.says)" />
        </div>
    </template>
</template>
