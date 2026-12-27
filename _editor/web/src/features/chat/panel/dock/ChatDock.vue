<!-- The dock over the composer: whichever of its lines stands, or its icons alone while the reader has it folded. -->
<script setup lang="ts">
import { computed, provide, ref } from "vue";
import ChatDockSeats from "./ChatDockSeats.vue";
import { DOCK_BOX } from "./dockBox";
import { useDock } from "./dockSeats";

// ONE PLACE FOR EVERY LINE, whichever component draws it, and one of them at a time (dockSeats.ts). `joined`: the line is
// the message box's own top, tucked behind it, wherever the box stands right under it and is what answers the line.
defineProps<{ joined?: boolean }>();

const dock = useDock();
const folded = computed(() => dock?.folded.value === true);

const box = ref<HTMLElement>();
provide(DOCK_BOX, box);
</script>

<template>
    <section ref="box" class="chat-dock" :class="{ 'chat-dock-joined': joined }" data-chat-dock>
        <div v-if="folded" class="chat-dock-rail flex justify-end px-1" data-dock-rail><ChatDockSeats /></div>
        <slot />
    </section>
</template>
