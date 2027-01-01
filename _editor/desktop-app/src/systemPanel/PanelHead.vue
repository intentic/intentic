<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { inject } from "vue";
import { GO_BACK } from "./goBack";

// A panel's first lines: what it is about and how that stands, as the clock's inbox and the account's menu beside it begin.
// One behind the system's first panel begins with the way back to it (`back`).
const { title, note, back = false } = defineProps<{ title: string; note?: string | undefined; back?: boolean }>();

const t = useT();
const goBack = inject(GO_BACK, undefined);
</script>

<template>
    <header class="flex" :class="back ? `min-h-7 items-center gap-1.5` : `items-baseline gap-3`">
        <button
            v-if="back && goBack"
            type="button"
            :class="ui.iconButton({ size: `md` }, `-ms-1.5`)"
            :aria-label="t(`ui.action.back`)"
            data-panel-back
            @click="goBack"
        >
            <Icon name="arrow-left" class="text-xs" />
        </button>
        <div class="min-w-0 flex-1">
            <h2 class="text-sm font-medium text-content">{{ title }}</h2>
            <p v-if="note" class="mt-0.5 text-xs text-muted">{{ note }}</p>
        </div>
        <slot />
    </header>
</template>
