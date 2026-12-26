<!-- THIS COMPUTER ON INTENTIC OS'S SCREEN, a tab of Intentic Browser's there (the app's shell/places.rs): this computer's own
     shell (local/LocalShell.vue) under the browser's bars, which are of the browser's window and have the sandboxes and the
     account that shell draws elsewhere. -->
<script setup lang="ts">
import LocalShell from "../../local/LocalShell.vue";
</script>

<template>
    <LocalShell barred />
</template>
