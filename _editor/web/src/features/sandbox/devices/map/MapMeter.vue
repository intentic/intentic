<!-- A BAR ON THE COMPUTER'S OWN SCALE: its whole length is all the memory (or disk) the computer has, whichever row it is on,
     so a sandbox's bar and the total under it are read against each other. The filled part is what is taken now, cut per
     sandbox on the total; the paler part behind it is what this one may take. -->
<script setup lang="ts">
const {
    parts,
    ceiling,
    full = false,
    lit,
} = defineProps<{
    /** What is taken, each part a share of the whole. */
    parts: readonly { readonly id: string; readonly share: number }[];
    /** The share it was given at most; absent where it may take all of it. */
    ceiling?: number | undefined;
    /** Nearly all of what it may take: the one state of a bar worth its own ink. */
    full?: boolean;
    /** The part under the pointer, here or on its row. */
    lit?: string | undefined;
}>();

const emit = defineEmits<{ hover: [id: string | undefined] }>();

const width = (share: number) => ({ width: `${(share * 100).toFixed(2)}%` });
</script>

<template>
    <!-- allow(drawn-roles): a meter in parts, each one a sandbox to point at -->
    <span class="relative block h-1.5 overflow-hidden rounded-full bg-content/8">
        <span v-if="ceiling !== undefined" class="absolute inset-y-0 left-0 rounded-full bg-content/10" :style="width(ceiling)" />
        <span class="relative flex h-full gap-px">
            <span
                v-for="part in parts"
                :key="part.id"
                class="h-full min-w-0.5 shrink-0 transition-colors"
                :class="lit === part.id ? `bg-primary-500` : full ? `bg-warning` : `bg-content/45`"
                :style="width(part.share)"
                @mouseenter="emit(`hover`, part.id)"
                @mouseleave="emit(`hover`, undefined)"
            />
        </span>
    </span>
</template>
