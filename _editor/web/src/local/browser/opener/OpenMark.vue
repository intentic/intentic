<!-- What a thing is known by where it is offered, and again where it is about to stand (split/LandingPreview.vue), there as
     `large` as a program on a desktop: an app by its own mark, everything else as the strip has it. A site whose icon is not
     known goes by its first letter, as on a new tab. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import AppMark from "../../../features/run/apps/AppMark.vue";
import TabMark from "../../../features/browsers/strip/TabMark.vue";
import type { OpenFace } from "./openThings";

const { face, large = false } = defineProps<{ face: OpenFace; large?: boolean }>();
</script>

<template>
    <AppMark v-if="face.app !== undefined" :mark="face.app" :name="face.label" :size="large ? 72 : 24" />
    <span
        v-else-if="large"
        class="flex size-18 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-card p-2.5 text-3xl text-content"
        aria-hidden="true"
    >
        <img v-if="face.favicon !== undefined" :src="face.favicon" alt="" draggable="false" class="size-9 object-contain" />
        <SandboxLogo v-else-if="face.place !== undefined" :image="face.place.image" :name="face.place.name" class="rounded-lg" />
        <span v-else-if="face.icon === `globe`" class="font-medium uppercase">{{ face.label.slice(0, 1) }}</span>
        <Icon v-else :name="face.icon" />
    </span>
    <span
        v-else-if="face.icon === `globe`"
        class="flex size-6 shrink-0 items-center justify-center rounded-full bg-content/6 text-2xs text-muted uppercase"
        aria-hidden="true"
    >
        <img v-if="face.favicon !== undefined" :src="face.favicon" alt="" draggable="false" class="size-4 object-contain" />
        <template v-else>{{ face.label.slice(0, 1) }}</template>
    </span>
    <TabMark v-else :tab="face" large />
</template>
