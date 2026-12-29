<!-- WHICH ACCOUNT A TAB IS SIGNED IN WITH, where it is another than the person's usual one: its letter on its colour, the same
     on the strip, in the address bar and in the list of them. Whoever draws it says the name to somebody who cannot see it. -->
<script setup lang="ts">
import type { StripAccount } from "../stripTab";

defineProps<{ account: Pick<StripAccount, `mark` | `hue`> }>();
</script>

<template>
    <span
        class="flex h-3.5 min-w-3.5 shrink-0 items-center justify-center rounded-sm px-0.5 text-3xs font-semibold leading-none text-white"
        :style="{ backgroundColor: `oklch(50% 0.13 ${account.hue})` }"
        aria-hidden="true"
        >{{ account.mark }}</span
    >
</template>
