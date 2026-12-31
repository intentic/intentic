<!-- The dock over the composer: whichever of its lines stands. -->
<script setup lang="ts">
import { provide, ref } from "vue";
import { DOCK_BOX } from "./dockBox";

// ONE PLACE FOR EVERY LINE, whichever component draws it, and one of them at a time (dockSeats.ts). `joined`: the line is
// the message box's own top, tucked behind it, wherever the box stands right under it and is what answers the line.
defineProps<{ joined?: boolean }>();

const box = ref<HTMLElement>();
provide(DOCK_BOX, box);
</script>

<template>
    <section ref="box" class="chat-dock" :class="{ 'chat-dock-joined': joined }" data-chat-dock>
        <slot />
    </section>
</template>
