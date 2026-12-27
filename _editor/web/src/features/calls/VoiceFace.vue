<!-- A person's face in a call, and round it a ring as wide as they are loud. -->
<script setup lang="ts">
import { Avatar } from "@intentic/ui";
import { useTemplateRef } from "vue";
import type { CallLink } from "../../models/calls/callLink";
import type { FaceLook } from "./callPeople";
import { useVoice } from "./voices";

const { link } = defineProps<{ size: number; look: FaceLook; link: CallLink | undefined }>();
const element = useTemplateRef<HTMLElement>(`element`);
useVoice(element, () => link);
</script>

<template>
    <!-- With motion reduced the ring keeps one width, there while they speak and gone while they do not. -->
    <span ref="element" class="group/voice relative flex shrink-0 rounded-full" aria-hidden="true" data-voice-face>
        <span
            class="absolute inset-0 rounded-full bg-primary-500 opacity-[calc(var(--voice,0)*2)] transition-[scale,opacity] duration-100 ease-linear [scale:calc(1+var(--voice,0)*0.26)] motion-reduce:opacity-0 motion-reduce:[scale:1.1] motion-reduce:group-data-speaks/voice:opacity-100"
        />
        <Avatar :size="size" v-bind="look" class="relative" />
    </span>
</template>
