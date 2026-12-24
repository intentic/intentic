<!-- The rows behind a fold's own row, where they are the host's to choose and one may stay drawn while it is shut (a tray's
     finished runs, less the one whose chat is on screen). Opening, the rows slide out from under the fold's row and the
     first of them are kept in sight; shutting, back under it (../../motion/fold.ts, useListFold). -->
<script setup lang="ts">
import { ref } from "vue";
import { useListFold } from "../../motion/fold.js";

const { open } = defineProps<{ open: boolean }>();

const list = ref<HTMLElement>();
useListFold(list, () => open);
</script>

<template>
    <div ref="list" class="relative flex flex-col"><slot /></div>
</template>
