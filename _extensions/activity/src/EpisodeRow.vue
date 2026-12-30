<script setup lang="ts">
import { ui, DisclosureRow, formatElapsed, formatTime, formatTimestamp, Icon, type IconName, StatusBadge, timeAgo } from "@intentic/extension-ui";
import { computed, inject, ref } from "vue";
import { type Episode, sourceLabel, typeLabel } from "./episodes";
import { host } from "./host";
import { t } from "./i18n.js";
import RunChanges from "./RunChanges.vue";
import { SOURCE_NAMES } from "./useSourceNames";

// One thing that happened, one line collapsed; expanded shows the daemon's raw events and the transcript link. A
// `<DisclosureRow>`: lead glyph, title, description, trailing `#meta` facts, and the expanded block are its slots.
// `#meta` is how it ran; the description line is what it was.

const { episode } = defineProps<{ episode: Episode }>();

const api = host();
const open = ref(false);
// The view's source names; absent (a row drawn on its own) means every source reads as its key.
const names = inject(SOURCE_NAMES, undefined);
const nameOf = (key: string): string => sourceLabel(key, names?.value);

const KIND_ICONS: Readonly<Record<Episode["kind"], IconName>> = { turn: `sparkles`, message: `arrow-down-left`, event: `cog` };
const KIND_TINTS: Readonly<Record<Episode["kind"], string>> = { turn: `text-link`, message: `text-info`, event: `text-subtle` };

// The kit's span of time, as every other duration reads; raw milliseconds are unreadable.
const duration = computed(() => (episode.durationMs === undefined ? undefined : formatElapsed(Math.round(episode.durationMs / 1000))));
// Without this, a sub-cent cost would round to $0.00 and read as free.
const cost = computed(() => (episode.costUsd === undefined ? undefined : episode.costUsd < 0.01 ? `<$0.01` : `$${episode.costUsd.toFixed(2)}`));

// Preview only when the headline didn't come from this same content: an untitled turn's headline already is its detail,
// so showing it again would repeat one sentence twice.
const preview = computed(() => (episode.titled ? episode.detail : undefined));

// This row's identity, in reading order, omitting anything absent.
const facts = computed(() =>
    [
        episode.typeName,
        episode.author === undefined ? undefined : t(`episodeRow.from`, { author: episode.author }),
        episode.channelId === undefined ? undefined : `#${episode.channelId}`,
        episode.runtime === undefined ? undefined : nameOf(episode.runtime),
        episode.outbound > 0 ? t(`episodeRow.outboundCalls`, { count: episode.outbound }, episode.outbound) : undefined,
    ].filter((fact): fact is string => fact !== undefined),
);
</script>

<template>
    <!-- The disclosure pair owns focus; the headline remains the navigation link. -->
    <DisclosureRow v-model:open="open" density="compact" hit="pair" controls="under" :toggle-label="episode.label">
        <template #lead="{ iconClass }">
            <Icon :name="KIND_ICONS[episode.kind]" :class="[iconClass, open ? `` : KIND_TINTS[episode.kind]]" />
        </template>

        <!-- Only wraps in a button when there's a transcript to open, since a dead link affordance is worse than none. -->
        <template #title>
            <button
                v-if="episode.sessionId"
                type="button"
                class="block w-fit max-w-full cursor-pointer truncate text-left hover:text-link hover:underline"
                v-tooltip.top.overflow="episode.label"
                @click="api.chat.openSession(episode.sessionId)"
            >
                {{ episode.label }}
            </button>
            <span v-else class="block min-w-0 truncate" v-tooltip.top.overflow="episode.label">{{ episode.label }}</span>
        </template>

        <!-- Facts and preview share one line in the row metadata. -->
        <template v-if="facts.length > 0 || preview || episode.error" #description>
            <span class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span v-for="fact in facts" :key="fact">{{ fact }}</span>
                <!-- The preview uses a zero flex basis so it can shrink. -->
                <span v-if="!open && preview" class="min-w-0 flex-1 truncate text-subtle">{{ preview }}</span>
            </span>
            <span v-if="episode.error" class="mt-0.5 block break-words text-danger">{{ episode.error }}</span>
        </template>

        <!-- How it ran: trailing and tabular, so times and costs line up down the list. -->
        <template #meta>
            <StatusBadge v-if="episode.failed" variant="danger" :label="t(`episodeRow.failed`)" size="xs" />
            <span v-if="duration">{{ duration }}</span>
            <span v-if="cost">{{ cost }}</span>
            <span v-tooltip.top="formatTimestamp(episode.at)">{{ timeAgo(episode.at) }}</span>
        </template>

        <!-- The daemon's own rows, oldest first, unedited. -->
        <template #below>
            <div class="flex flex-col gap-1">
                <p v-if="episode.detail" class="whitespace-pre-wrap break-words text-2xs text-muted">{{ episode.detail }}</p>
                <div v-for="entry in episode.events" :key="entry.id" class="flex flex-wrap items-baseline gap-x-2 text-2xs">
                    <span class="font-mono text-subtle">{{ formatTime(entry.at) }}</span>
                    <span class="text-muted">{{ typeLabel(entry.type) }}</span>
                    <span v-if="entry.method" class="font-mono text-subtle">{{ entry.method }} {{ entry.endpoint }}</span>
                    <span v-if="entry.outcome === `error`" class="text-danger">{{ entry.error ?? t(`episodeRow.error`) }}</span>
                </div>
                <div class="flex flex-wrap items-center gap-x-3 font-mono text-2xs text-subtle/70">
                    <span v-if="episode.sessionId">{{ t(`episodeRow.session`, { sessionId: episode.sessionId }) }}</span>
                    <span>{{ t(`episodeRow.source`, { sourceKey: nameOf(episode.sourceKey) }) }}</span>
                </div>
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <button
                        v-if="episode.sessionId"
                        type="button"
                        :class="ui.textButton({ size: `xs` })"
                        @click="api.chat.openSession(episode.sessionId)"
                    >
                        <Icon name="external-link" class="shrink-0" /> {{ t(`episodeRow.openTranscript`) }}
                    </button>
                    <RunChanges v-if="episode.kind === `turn` && episode.conversationId" :conversation-id="episode.conversationId" :from="episode.at" :until="episode.until" />
                </div>
            </div>
        </template>
    </DisclosureRow>
</template>
