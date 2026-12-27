<!-- What the dock adds after a whole card's own answers (ChatDockCard), in their row: what else the words in the box could be, and the other lines' icons at the end. -->
<script setup lang="ts">
import ChatDockInstead from "./ChatDockInstead.vue";
import ChatDockSeats from "./ChatDockSeats.vue";
import { useDock } from "./dockSeats";

const dock = useDock();
</script>

<template>
    <ChatDockInstead v-if="dock?.typing.value !== undefined" />
    <ChatDockSeats v-if="dock?.several.value" class="ml-auto @md:ml-0" />
</template>
