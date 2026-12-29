<script setup lang="ts">
import { basePx, Button, Row, toneFill, tonePlate, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { LandedCard } from "./providerGrid";

// WHAT JUST CONNECTED HERE, said as the first row of the list it joined: a tick in the column where the accounts' meters
// stand, the name where theirs start, who signed in beside it as each account says its own, and the one next move where
// their ⋯ sits. A sign-in that sent the reader to the provider's page says where the accounts say how they stand that the
// page is free to close: it is left open behind this one, and nothing else told them they were done with it. One line, as
// they are (ConnectionRow.vue), so arriving never changes the height of the rows it arrives above.
// 2026-12-15: it was a card of its own, a 40px disc beside three stacked lines in three sizes, a fourth line loose under
// the button, nothing in line with the rows below, and a success wash played over the box before its words had faded in.
// The owner sent it back on layout and type. The sandbox it went to is not said: this page is that sandbox's settings.

const t = useT();

const { landing, chatLabel } = defineProps<{
    landing: LandedCard;
    // The words on the press, which go to a chat: where that chat is depends on where this page is shown.
    chatLabel?: string | undefined;
}>();
const emit = defineEmits<{ chat: [] }>();

const { mobile } = useDevice();
const title = computed(() => {
    const provider = landing.label;
    if (landing.ready === true) {
        return t(`connect.landed.readyTitle`, { provider });
    }
    return landing.refreshed ? t(`connect.landed.refreshedTitle`, { provider }) : t(`connect.landed.title`, { provider });
});
const tabLine = computed(() => (landing.tab === undefined ? undefined : t(`connect.landed.closeTab`, { destination: landing.tab })));
</script>

<template>
    <!-- Tinted as a whole and arriving as a whole: the tint, the words and the press rise in on one clock, and the tick lands last. -->
    <Row :class="toneFill(`success`, `soft`, `ui-enter`)" role="status" :one-line="!mobile">
        <template #lead="{ mark }">
            <span class="flex shrink-0 items-center justify-center" :style="{ width: basePx(mark) }">
                <!-- The one solid mark on the list: every other row leads with a meter or a dot. -->
                <span :class="tonePlate(`success`, `flex size-5 items-center justify-center rounded-full`)">
                    <Icon name="check" class="text-2xs motion-safe:animate-[ui-check-in_320ms_cubic-bezier(0.2,0.9,0.3,1.25)_160ms_both]" />
                </span>
            </span>
        </template>
        <!-- The name and its note are set as an account row sets them (ConnectionRow.vue), so the two read as one list. -->
        <template #title>
            <span class="flex h-5 min-w-0 items-center gap-x-2.5">
                <span class="min-w-0 truncate border border-transparent px-1">{{ title }}</span>
                <span v-if="landing.who" v-tooltip.overflow="landing.who" class="min-w-0 flex-1 truncate text-2xs font-normal text-subtle">
                    {{ landing.who }}
                </span>
            </span>
        </template>
        <template v-if="tabLine && mobile" #description>
            <span class="block truncate px-[calc(0.25rem+1px)]">{{ tabLine }}</span>
        </template>
        <template v-if="tabLine && !mobile" #meta>
            <span class="max-w-[min(18rem,34cqi)] truncate text-muted" v-tooltip.overflow="tabLine">{{ tabLine }}</span>
        </template>
        <template #control>
            <Button tier="accent" size="small" :label="chatLabel ?? t(`connect.connect.startChatting`)" @click="emit(`chat`)" />
        </template>
    </Row>
</template>
