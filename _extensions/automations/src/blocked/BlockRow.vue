<!-- Somebody no agent is started on by itself: who, why and until when, and under it who flagged them, on what, and what it stopped since. -->
<script setup lang="ts">
import { appLink, Button, DisclosureRow, formatDateTime, Icon, type IconName } from "@intentic/extension-ui";
import type { BlockView } from "@intentic/sandbox-contract/schemas/blocks";
import { computed } from "vue";
import { nextIn, since } from "../cronSchedule";
import { host } from "../host";
import { t } from "../i18n.js";
import { whatOf, whoOf } from "./blockWords";
import { useStopped } from "./useBlocks";

const { block, mayChange, busy = false, open = false } = defineProps<{ block: BlockView; mayChange: boolean; busy?: boolean; open?: boolean }>();
const emit = defineEmits<{ keep: []; lift: [handOver: boolean]; "update:open": [open: boolean] }>();

const ICON = { spam: `ban`, harmful: `exclamation-triangle`, newcomers: `users` } as const satisfies Record<BlockView[`kind`], IconName>;

const who = computed(() => whoOf(block));
// The reason moves under the row once it is open, whole.
const description = computed(() => [whatOf(block), block.kind === `newcomers` ? undefined : t(`blocked.kind.${block.kind}`), open ? undefined : block.why].filter((part) => part !== undefined && part !== ``).join(` · `));
const { stopped } = useStopped(
    () => block,
    () => open,
);

const api = host();
const agentLink = computed(() => {
    const { by } = block;
    return by.kind === `agent` ? appLink(api.href(api.links.agent(by.conversationId)), () => api.chat.openAgent(by.conversationId)) : undefined;
});
const author = computed(() => ({ agent: t(`blocked.byAgent`), person: block.by.kind === `person` ? (block.by.email ?? t(`blocked.byPerson`)) : ``, sandbox: t(`blocked.bySandbox`) })[block.by.kind]);
</script>

<template>
    <DisclosureRow
        :icon="ICON[block.kind]"
        :tone="block.kind === `harmful` ? `danger` : undefined"
        :title="who"
        :description="description"
        :toggle-label="who"
        :open="open"
        @update:open="(next: boolean) => emit(`update:open`, next)"
    >
        <template #control>
            <span v-if="block.stopped > 0" class="hidden shrink-0 text-xs tabular-nums text-muted @xl:block">{{ t(`blocked.stopped`, { count: block.stopped }, block.stopped) }}</span>
            <span class="shrink-0 whitespace-nowrap text-right text-xs text-subtle" v-tooltip.top="block.endsAt === undefined ? undefined : formatDateTime(block.endsAt)">
                {{ block.endsAt === undefined ? t(`blocked.kept`) : t(`blocked.ends`, { at: nextIn(block.endsAt) }) }}
            </span>
        </template>

        <template #below>
            <div class="flex flex-col gap-3 pt-1 pb-1">
                <p v-if="block.why !== ``" class="text-sm text-content">{{ block.why }}</p>
                <p class="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs text-muted">
                    <a v-if="agentLink" v-bind="agentLink" class="text-link underline-offset-2 hover:underline">{{ author }}</a>
                    <span v-else>{{ author }}</span>
                    <span class="text-subtle" v-tooltip.top="formatDateTime(block.at)">{{ since(block.at) }}</span>
                    <template v-if="block.on">
                        <span class="text-subtle" aria-hidden="true">·</span>
                        <a v-if="block.on.url" :href="block.on.url" target="_blank" rel="noopener" class="min-w-0 truncate text-link underline-offset-2 hover:underline">{{ block.on.title }}</a>
                        <span v-else class="min-w-0 truncate">{{ block.on.title }}</span>
                    </template>
                </p>

                <section v-if="stopped.length > 0" class="flex min-w-0 flex-col gap-1">
                    <h4 class="text-xs font-medium text-muted">{{ t(`blocked.stoppedSince`) }}</h4>
                    <ul class="flex flex-col gap-0.5">
                        <li v-for="input in stopped" :key="input.id" class="flex min-w-0 items-baseline gap-2 text-xs">
                            <a v-if="input.url" :href="input.url" target="_blank" rel="noopener" class="min-w-0 truncate text-link underline-offset-2 hover:underline">{{ input.title }}</a>
                            <span v-else class="min-w-0 truncate text-content">{{ input.title }}</span>
                            <span class="shrink-0 text-subtle">{{ since(input.at) }}</span>
                        </li>
                    </ul>
                </section>

                <div v-if="mayChange" class="flex flex-wrap gap-2">
                    <Button size="small" tier="boring" :disabled="busy" :label="block.newcomers === undefined ? t(`blocked.lift`) : t(`blocked.letIn`)" @click="emit(`lift`, false)">
                        <template #icon><Icon name="unlock" /></template>
                    </Button>
                    <Button v-if="block.stopped > 0" size="small" tier="boring" :disabled="busy" :label="t(`blocked.liftAndStart`)" @click="emit(`lift`, true)">
                        <template #icon><Icon name="play" /></template>
                    </Button>
                    <Button v-if="block.endsAt !== undefined && block.newcomers === undefined" size="small" tier="boring" :disabled="busy" :label="t(`blocked.keep`)" @click="emit(`keep`)">
                        <template #icon><Icon name="lock" /></template>
                    </Button>
                </div>
            </div>
        </template>
    </DisclosureRow>
</template>
