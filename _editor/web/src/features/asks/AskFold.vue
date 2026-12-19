<!-- The fold of the ask the Asks page has open, at the end of its card's header (CARD_HEADER_TAIL), as the dock over a composer draws its own (ChatAskControls). -->
<script lang="ts">
import type { InjectionKey } from "vue";

/** Provided by the line whose card is open: folds it back to its line. */
export const ASK_FOLD: InjectionKey<() => void> = Symbol(`ask-fold`);
</script>

<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { inject } from "vue";

const t = useT();

const fold = inject(ASK_FOLD, undefined);
</script>

<template>
    <!-- `-my-1`: the press stands over the header's padding rather than growing it, as the dock's does. -->
    <span v-if="fold" class="-my-1 flex shrink-0 items-center self-start">
        <button
            type="button"
            :class="ui.iconButton({ size: `sm` })"
            aria-expanded="true"
            :aria-label="t(`chat.askDock.fold`)"
            v-tooltip.top="t(`chat.askDock.fold`)"
            @click="fold()"
        >
            <Icon name="chevron-down" class="text-2xs" />
        </button>
    </span>
</template>
