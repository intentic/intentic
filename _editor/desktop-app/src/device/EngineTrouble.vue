<script setup lang="ts">
import { Button, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import DockerCard from "../components/DockerCard.vue";
import { openUrl } from "../desktop";
import { engineBackgroundShown, engineDownSentence } from "./engine/engine";
import { DOCKER_DOCS, useDevice } from "./useDevice";

// THE ENGINE THE SANDBOXES RUN IN, while the app is starting it and after a start that did not work out. It leads the
// sandboxes because a list drawn above a dead Docker is a list of things that are not there.

const t = useT();
const {
    info,
    refresh,
    engineListening,
    dockerStarting,
    dockerReport,
    dockerStartedAt,
    dockerCardShown,
    startDocker,
    openDocker,
    onOurEngine,
    listError,
    running,
} = useDevice();
</script>

<template>
    <DockerCard
        v-if="dockerCardShown"
        :starting="dockerStarting"
        :started-at="dockerStartedAt"
        :limit-seconds="info?.engineLimitSeconds"
        :report="dockerReport"
        :os="info?.os"
        :ours="onOurEngine"
        @start="startDocker(`card`)"
        @open="openDocker"
        @install="openUrl(DOCKER_DOCS)"
    />
    <!-- Docker answered and refused, or never answered: its own words, and the press that asks again. -->
    <Notice v-else-if="listError" tone="warning" class="items-start text-2xs">
        <span class="block font-medium">{{ t(`desktop.app.dockerDidntAnswer`) }}</span>
        <span class="mt-0.5 block font-mono break-words text-subtle">{{ listError }}</span>
        <Button class="mt-2" size="small" tier="accent" :label="t(`desktop.docker.checkAgain`)" :disabled="running" @click="refresh" />
    </Notice>
    <!-- Docker is down and nothing here started it on its own: the start is offered rather than taken (Runs in the background's, DeviceView.vue). -->
    <Notice v-else-if="engineListening === false && !engineBackgroundShown" tone="warning" icon="box" class="items-center">
        {{ engineDownSentence }}
        <template #actions>
            <Button
                size="small"
                tier="accent"
                :label="onOurEngine ? t(`desktop.app.startEngine`) : t(`desktop.app.startDocker`)"
                @click="startDocker(`notice`)"
            />
        </template>
    </Notice>
</template>
