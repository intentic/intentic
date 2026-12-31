<!-- The tools of a view opened in the side panel, in the panel's one bar beside its tab (sideBar.ts), so the view starts
     right under the tabs. Drawn anywhere else, they are a bar over the view. -->
<script setup lang="ts">
import { useSideBarSeat } from "./sideBar.js";

const seat = useSideBarSeat();
</script>

<template>
    <Teleport defer :to="seat ?? `body`" :disabled="seat === undefined">
        <div class="flex min-w-0 items-center gap-1.5" :class="seat === undefined ? `min-h-9 shrink-0 border-b border-line bg-card px-3 py-1` : ``">
            <slot />
        </div>
    </Teleport>
</template>
