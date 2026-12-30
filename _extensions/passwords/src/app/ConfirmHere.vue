<!-- "Confirm on this computer", beside whatever waits for the person's yes; nothing in Comfort, which asks for none. -->
<script setup lang="ts">
import { Icon } from "@intentic/extension-ui";
import { t } from "../i18n.js";
import { useComfort } from "./comfort.js";

const comfort = useComfort();
</script>

<template>
    <p v-if="!comfort" class="flex items-center gap-1.5 text-2xs text-info" role="status"><Icon name="spinner" spin />{{ t(`app.confirmHere`) }}</p>
</template>
