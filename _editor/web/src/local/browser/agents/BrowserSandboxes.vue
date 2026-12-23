<!-- THE SANDBOXES WHOSE AGENTS REACH THIS BROWSER, in the Agents card: how each connection stands, and its end. With none,
     the way to the workspace, where one is connected. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { LocalBrowserSandbox } from "../../../app/environments/localHost";

const { sandboxes } = defineProps<{ sandboxes: readonly LocalBrowserSandbox[] }>();
const emit = defineEmits<{ connect: []; disconnect: [url: string] }>();

const t = useT();
const failure = (why: string | undefined): string => {
    switch (why) {
        case `expired`:
            return t(`local.browser.sandboxes.expired`);
        case `unreachable`:
        case `starting`:
            return t(`local.browser.sandboxes.unreachable`);
        default:
            return t(`local.browser.sandboxes.failed`);
    }
};
const stateOf = ({ state, why }: LocalBrowserSandbox): string => {
    if (state === `failed`) {
        return failure(why);
    }
    return state === `open` ? t(`local.browser.sandboxes.open`) : t(`local.browser.sandboxes.connecting`);
};
</script>

<template>
    <div v-if="sandboxes.length > 0" class="flex flex-col gap-1">
        <div v-for="sandbox in sandboxes" :key="sandbox.url" class="flex items-center gap-2" data-browser-sandbox>
            <span class="min-w-0 flex-1 truncate text-xs text-content" :title="sandbox.host">{{ sandbox.name }}</span>
            <span class="shrink-0 text-2xs" :class="sandbox.state === `failed` ? `text-danger` : `text-muted`">{{ stateOf(sandbox) }}</span>
            <button
                type="button"
                :class="ui.iconButton({ round: true }, `shrink-0`)"
                :aria-label="`${t(`ui.action.disconnect`)}: ${sandbox.name}`"
                :title="t(`ui.action.disconnect`)"
                @click="emit(`disconnect`, sandbox.url)"
            >
                <Icon name="times" class="text-2xs" />
            </button>
        </div>
    </div>
    <button
        v-else
        type="button"
        class="-mx-1 flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left text-xs text-content transition-colors hover:bg-content/5"
        @click="emit(`connect`)"
    >
        <Icon name="box" class="shrink-0 text-2xs text-muted" />
        <span class="min-w-0 flex-1 truncate">{{ t(`local.browser.sandboxes.connect`) }}</span>
        <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle" />
    </button>
</template>
