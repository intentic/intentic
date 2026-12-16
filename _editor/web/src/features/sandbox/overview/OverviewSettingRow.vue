<!-- ONE ROW OF THE OVERVIEW'S LISTS, as a pair: what it is on the left, quiet, and its value on the right, where it is
     changed (overviewLook.ts draws a value that is its own press). The default slot is the value and whatever a row has to
     say under it (a refusal, a change in flight); `action` is a control that is not the value itself, a switch or a
     copy, at the row's end. Rendered inside a list's <dl>, as one name with its descriptions. -->
<script setup lang="ts">
defineProps<{
    label: string;
    // The id of the row's switch, when it has one: the name then presses it.
    labelFor?: string;
    // A value as long as an address: beside its name only once the row has room for the whole of it (28rem holds a sandbox host), over it
    // below that, where beside it the address broke mid-host. Until 2026-12-08 it stood over its value at every width,
    // a row's height spent on a wide card with the room to spare.
    stacked?: boolean;
    // A value of a few words (a machine's name): beside its name from 18rem. At the 24rem a sentence with a switch needs,
    // "Runs on" stood over "rog::wsl:archlinux" in the details column, 344px at the page's widest (2026-12-16).
    brief?: boolean;
}>();
</script>

<template>
    <!-- Its own container: beside its value only where the row has 24rem, over it on a narrower one. On a phone the 7rem
         name left the value a column a word or two wide ("Sleeps when / nobody uses / it, and…", seven lines), and at
         20rem a row with a switch still left its sentence 10rem, three lines (2026-12-05). -->
    <div class="@container/setting flex min-w-0 flex-wrap items-start gap-x-3 py-1">
        <dt
            class="shrink-0 basis-full pt-1 text-xs text-subtle"
            :class="
                stacked
                    ? `@md/setting:w-28 @md/setting:basis-auto @md/setting:py-1`
                    : brief
                      ? `@2xs/setting:w-28 @2xs/setting:basis-auto @2xs/setting:py-1`
                      : `@sm/setting:w-28 @sm/setting:basis-auto @sm/setting:py-1`
            "
        >
            <label v-if="labelFor" :for="labelFor" class="cursor-pointer">{{ label }}</label>
            <template v-else>{{ label }}</template>
        </dt>
        <dd class="flex min-w-0 flex-1 flex-col items-start gap-1 text-xs text-content"><slot /></dd>
        <dd v-if="$slots[`action`]" class="flex h-6 shrink-0 items-center"><slot name="action" /></dd>
    </div>
</template>
