<!-- One thing of a copy: how far it is, or the one step left for the person, with the press for it on the same line. -->
<script setup lang="ts">
import type { CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { Button, Icon, Meter, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { itemPercent } from "../../../models/copies/copyJob";
import AppMark from "../../run/apps/AppMark.vue";
import { itemIcon } from "./copyWords";
import { nextLabel, nextPath } from "./copyNext";

const {
    item,
    acting = undefined,
    opens = false,
} = defineProps<{
    item: CopyJobItem;
    /** Which of its presses is on its way. */
    acting?: `retry` | `undo` | `open` | undefined;
    /** It is an app that can be opened here now. */
    opens?: boolean;
}>();
const emit = defineEmits<{ retry: []; undo: []; open: [] }>();

const t = useT();
const percent = computed(() => itemPercent(item));
const line = computed(() => {
    switch (item.phase) {
        case `failed`:
            return item.error;
        case `setting-up`:
            return item.detail ?? t(`sandbox.copy.settingUp`);
        case `done`:
            return item.next === undefined ? undefined : (item.next.note ?? nextLine.value);
        case `cancelled`:
            return t(`sandbox.copy.notCopied`);
        case `undone`:
            return t(`sandbox.copy.undone`);
        default:
            return item.detail;
    }
});
const nextLine = computed(() => {
    switch (item.next?.kind) {
        case `sign-in`:
            return t(`sandbox.copy.signInLine`);
        case `rebuild`:
            return t(`sandbox.copy.rebuildLine`);
        case `turn-on`:
            return t(`sandbox.copy.turnOnLine`);
        case `add-credential`:
            return t(`sandbox.copy.addCredentialLine`);
        default:
            return undefined;
    }
});
const to = computed(() => (item.phase === `done` && item.next !== undefined && !opens ? nextPath(item) : undefined));
</script>

<template>
    <div class="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2" :data-copy-job-item="item.id">
        <AppMark v-if="item.mark" :mark="item.mark" :name="item.label" :size="20" :idle="item.phase === `waiting`" />
        <span v-else class="flex w-5 shrink-0 justify-center text-sm text-subtle"
            ><Icon :name="itemIcon({ kind: item.kind, expandable: false })" aria-hidden="true"
        /></span>
        <span class="min-w-0 flex-1 basis-44">
            <span class="block truncate text-xs text-content pointer-coarse:whitespace-normal">{{ item.label }}</span>
            <span v-if="line" class="block text-2xs" :class="item.phase === `failed` ? toneInk(`danger`) : `text-muted`">{{ line }}</span>
        </span>
        <!-- One small bar per moving thing: what is slow is seen without reading a number. -->
        <Meter
            v-if="item.phase === `copying`"
            :value="(percent ?? 0) / 100"
            class="w-24 shrink-0"
            :label="item.label"
            :valuetext="`${percent ?? 0}%`"
        />
        <Icon v-else-if="item.phase === `setting-up`" name="spinner" spin class="shrink-0 text-sm text-subtle" aria-hidden="true" />
        <span class="ml-auto flex shrink-0 items-center gap-2 empty:hidden">
            <Button v-if="item.phase === `failed`" tier="boring" size="small" :loading="acting === `retry`" @click="emit(`retry`)">{{
                t(`ui.action.tryAgain`)
            }}</Button>
            <Button v-if="item.undoable" tier="quiet" size="small" :loading="acting === `undo`" @click="emit(`undo`)">{{
                t(`sandbox.copy.undo`)
            }}</Button>
            <Button v-if="opens" tier="boring" size="small" :loading="acting === `open`" @click="emit(`open`)">
                {{ item.next?.kind === `sign-in` ? t(`sandbox.copy.openAndSignIn`) : t(`sandbox.copy.open`) }}
            </Button>
            <Button v-else-if="to !== undefined" :as="RouterLink" :to="to" tier="boring" size="small">{{ nextLabel(item) }}</Button>
        </span>
    </div>
</template>
