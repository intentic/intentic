<!-- HOME ASKS WHICH SANDBOX TO OPEN (2026-12-27): several of them, and nothing that says which one the person means, neither
     an address, nor this browser, nor what they last used on any computer (client/sandbox/recentSandboxes.ts
     `sandboxToOpen`). It opened the oldest of them until then, on every new browser and after every sign-out. The plates and
     the order are a new tab's and the rail's own; pressed, one opens as a press on its tile does, and it is remembered, so
     the question is asked once. Not on a phone, whose Home is the list itself (HomeSandboxes.vue). -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRouter } from "vue-router";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { sleepingOn } from "../../client/sandbox/wake/sandboxAnswer";
import { plateRowsWidth } from "../../components/rail/plateRows";
import SandboxPlate from "../../components/rail/SandboxPlate.vue";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import { useSandboxPresence } from "../../models/home/useSandboxPresence";
import { homeEntryPath } from "../../models/sandbox/sandboxScreen";
import { plateStanding } from "../sandbox/gates/switcherRows";

const t = useT();
const router = useRouter();
const { sandboxes } = useSandbox();
const readings = useSandboxPresence();
const plates = computed(() =>
    arrangedSandboxes(sandboxes.value).map((box) => {
        const reading = readings.value.get(box.id);
        return { box, reading, standing: plateStanding({ ...reading, machine: sleepingOn(box) }) };
    }),
);
</script>

<template>
    <section class="home-room home-pick flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto" data-home-pick aria-labelledby="home-pick-title">
        <div class="m-auto flex w-full max-w-4xl flex-col items-center gap-6 px-6 py-10">
            <h1 id="home-pick-title" class="text-lg font-medium text-content">{{ t(`home.pick.title`) }}</h1>
            <ul class="flex max-w-full flex-wrap justify-center gap-y-3" :style="{ width: plateRowsWidth(plates.length) }">
                <li v-for="{ box, reading, standing } in plates" :key="box.id" class="mx-1 w-28">
                    <SandboxPlate
                        :image="box.image ?? null"
                        :name="box.name"
                        :presence="reading?.presence"
                        :waits="(reading?.needsYou ?? 0) > 0"
                        :standing="standing"
                        @click="router.replace(homeEntryPath(box.id))"
                    />
                </li>
            </ul>
        </div>
    </section>
</template>

<style scoped>
/* Words standing on the picture, as a new tab's do (local/browser/newTab/NewTab.vue). */
.home-pick {
    --color-muted: var(--role-content);
    text-shadow: var(--wallpaper-ink-shadow, none);
}
</style>
