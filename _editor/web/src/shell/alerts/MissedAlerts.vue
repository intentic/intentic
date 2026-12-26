<!-- What rang while nobody was here and ran out before they were back: a line each saying what it was and what came of it,
     put away together. It asks for nothing, so it has no clock and no reply. -->
<script setup lang="ts">
import { Avatar, BrandMark, formatAge, Icon, ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { useAlertDesk } from "../../models/alerts/useAlertDesk";
import AlertScroll from "./AlertScroll.vue";

const t = useT();
const { missed, ahead, putAway } = useAlertDesk();
const now = useNow(true, 60_000);

// What was done instead, where that can be seen, or else the thing itself.
const whereOf = ({ outcome, source }: Alert): string | undefined => outcome?.url ?? source?.url;
</script>

<template>
    <div v-if="missed.length > 0" class="flex min-h-0 flex-col py-2.5">
        <div class="flex shrink-0 items-center gap-2 pr-2.5 pl-3.5">
            <p class="min-w-0 flex-1 text-xs text-muted">{{ t(`alerts.missed.title`, { count: missed.length }, missed.length) }}</p>
            <button type="button" :class="ui.iconButton(`-my-1`)" :aria-label="t(`ui.action.dismiss`)" @click="putAway(missed)">
                <Icon name="times" class="text-xs" />
            </button>
        </div>
        <AlertScroll class="mt-1 max-h-72">
            <component
                :is="whereOf(alert) === undefined ? `div` : `a`"
                v-for="alert in missed"
                :key="alert.id"
                :href="whereOf(alert)"
                target="_blank"
                rel="noopener noreferrer"
                class="flex items-center gap-2.5 px-3.5 py-1.5"
                :class="whereOf(alert) !== undefined && `transition-colors hover:bg-overlay`"
            >
                <Avatar v-if="alert.source?.author" :size="24" :name="alert.source.author.name" :src="alert.source.author.avatar" />
                <BrandMark v-else :size="24" :name="alert.title" :logo="alert.source?.logo" icon="bell" />
                <span class="min-w-0 flex-1 text-xs text-muted">
                    <span class="block truncate">
                        <span class="font-medium text-content">{{ alert.source?.author?.name ?? alert.title }}</span>
                        {{ alert.source?.quote }}
                    </span>
                    <!-- What its raiser said would happen comes in lower case, to be read after the time left. -->
                    <span class="block truncate first-letter:uppercase" :class="alert.outcome?.ok === false && `text-warning`">{{
                        alert.outcome?.words ?? alert.otherwise
                    }}</span>
                </span>
                <span class="shrink-0 text-xs text-muted tabular-nums">{{ formatAge(alert.raisedAt, now + ahead) }}</span>
            </component>
        </AlertScroll>
    </div>
</template>
