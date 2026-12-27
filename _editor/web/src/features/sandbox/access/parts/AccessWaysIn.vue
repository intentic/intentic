<script setup lang="ts">
import { useTier } from "../../../../client/sandbox/useTier";
import AccessPrograms from "./AccessPrograms.vue";
import AccessSignIn from "./AccessSignIn.vue";

// ACCESS ▸ WAYS IN: how a browser gets into this sandbox (AccessSignIn.vue), then what gets in with nobody signing in
// (AccessPrograms.vue), so the ways in are read in one place. Two tabs until 2026-12-27. The programs are a maintainer's,
// as the daemon refuses every read of theirs below.

const { canShip } = useTier();
</script>

<template>
    <div class="flex flex-col gap-6">
        <AccessSignIn />
        <AccessPrograms v-if="canShip" />
    </div>
</template>
