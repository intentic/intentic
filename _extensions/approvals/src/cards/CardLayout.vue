<!-- One item as its card of the Agents board opens it, under the title the board draws: where it comes from, what there is to read,
and the answer at the foot, after what it is about. The board's card is as narrow as a phone, so everything wraps. -->
<template>
    <div class="flex min-w-0 flex-col gap-3">
        <slot name="facts" />
        <slot />
        <div v-if="$slots[`when`] || $slots[`actions`]" class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div v-if="$slots[`when`]" class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted"><slot name="when" /></div>
            <div v-if="$slots[`actions`]" class="ml-auto flex flex-wrap items-center justify-end gap-2"><slot name="actions" /></div>
        </div>
    </div>
</template>
