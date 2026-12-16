<!-- The map before its code has come: its bar drawn for real (the hint and the view switch), over the drawing's outline as
     the map's own wait draws it. Drawn by the wait for the map's code (SandboxHub.vue) until it has been seen once. -->
<script setup lang="ts">
import MapBar from "./MapBar.vue";
import MapDrawingOutline from "./MapDrawingOutline.vue";
</script>

<template>
    <!-- SandboxMap's own column. -->
    <div class="flex flex-col gap-3">
        <MapBar />
        <MapDrawingOutline />
    </div>
</template>
