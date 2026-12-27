<!-- What the ticks come to, and the one press that starts it, kept in sight under the list: how many and how big, whether
     sign-ins go too, and what to leave out when it does not fit. -->
<script setup lang="ts">
import type { CopyItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { Button, Icon, ToggleSwitch, toneInk } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type CopyTally, roomOf } from "../../../models/copies/copyPlan";
import { someNames } from "../../../models/copies/copyJobWords";

const { tally, freeBytes, measuring, allowed, starting } = defineProps<{
    tally: CopyTally;
    freeBytes: number | undefined;
    /** Sizes are still coming in. */
    measuring: boolean;
    /** Whether the other sandbox lets its sign-ins and keys go at all. */
    allowed: boolean;
    starting: boolean;
}>();
const credentials = defineModel<boolean>("credentials", { required: true });
const emit = defineEmits<{ start: []; leave: [item: CopyItem] }>();

const t = useT();
const room = computed(() => roomOf(tally, freeBytes));
const count = computed(() => tally.items.length);
const only = computed(() => (count.value === 1 ? tally.items[0] : undefined));
const press = computed(() => {
    if (only.value !== undefined) {
        return t(`sandbox.copy.copyOne`, { name: only.value.label });
    }
    return count.value === 0 ? t(`sandbox.copy.copyNothing`) : t(`sandbox.copy.copyThings`, { count: count.value }, count.value);
});
// Said here and not only on its row, which stands in a closed group: pressing Copy is the yes to these.
const building = computed(() => tally.items.filter((item) => item.buildSteps === true));
const size = computed(() => {
    const sum = formatBytes(tally.bytes);
    return tally.sized ? sum : t(`sandbox.copy.atLeast`, { size: sum });
});
</script>

<template>
    <!-- On the canvas, so what scrolls under it does not show through. -->
    <div class="sticky bottom-0 z-10 -mx-1 bg-canvas px-1 pb-4 pt-2" data-copy-bar>
        <div class="flex flex-col divide-y divide-line-subtle rounded-xl border border-line bg-card">
            <label v-if="tally.holdsCredentials" class="flex items-center gap-3 px-4 py-2.5" :class="allowed ? `cursor-pointer` : ``">
                <span class="min-w-0 flex-1">
                    <span class="block text-sm text-content">{{ t(`sandbox.copy.withSignIns`) }}</span>
                    <!-- Who can use them stays in sight: it is what the switch is decided on. -->
                    <span class="block text-2xs text-muted">{{
                        !allowed
                            ? t(`sandbox.copy.signInsHeld`)
                            : credentials
                              ? t(`sandbox.copy.signInsOn`)
                              : tally.behind === 0
                                ? t(`sandbox.copy.signInsOff`)
                                : t(`sandbox.copy.signInsOffStays`, { count: tally.behind }, tally.behind)
                    }}</span>
                </span>
                <ToggleSwitch v-model="credentials" :disabled="!allowed" :aria-label="t(`sandbox.copy.withSignIns`)" />
            </label>
            <div v-if="room" class="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-xs">
                <span class="flex min-w-0 items-baseline gap-2 text-content">
                    <Icon name="exclamation-triangle" :class="toneInk(`warning`)" aria-hidden="true" />{{
                        t(`sandbox.copy.noRoom`, { size: formatBytes(room.short) })
                    }}
                </span>
                <span class="ml-auto flex flex-wrap items-center gap-2">
                    <Button v-for="item in room.leaveOut" :key="item.id" tier="boring" size="small" @click="emit(`leave`, item)">
                        {{ t(`sandbox.copy.leaveOut`, { name: item.label, size: formatBytes(item.bytes) }) }}
                    </Button>
                </span>
            </div>
            <p v-if="building.length > 0" class="px-4 py-2.5 text-xs text-muted">
                {{ t(`sandbox.copy.buildSteps`, { names: someNames(building) }, building.length) }}
            </p>
            <div class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                <span class="flex min-w-0 flex-1 basis-48 flex-col gap-0.5 max-md:basis-32">
                    <span class="flex items-baseline gap-1.5 text-sm tabular-nums text-content max-md:text-xs">
                        {{ t(`sandbox.copy.things`, { count, size }, count) }}
                        <Icon
                            v-if="measuring && !tally.sized"
                            name="spinner"
                            spin
                            class="text-2xs text-subtle"
                            :aria-label="t(`sandbox.copy.measuring`)"
                        />
                    </span>
                    <span v-if="tally.replacing > 0" class="text-2xs text-muted">{{
                        t(`sandbox.copy.replacing`, { count: tally.replacing }, tally.replacing)
                    }}</span>
                    <span v-else-if="freeBytes !== undefined && room === undefined" class="text-2xs tabular-nums text-muted">{{
                        t(`sandbox.copy.roomLeft`, { size: formatBytes(freeBytes) })
                    }}</span>
                </span>
                <Button tier="accent" :loading="starting" :disabled="count === 0 || room !== undefined" class="ml-auto" @click="emit(`start`)">
                    {{ press }}
                </Button>
            </div>
        </div>
    </div>
</template>
