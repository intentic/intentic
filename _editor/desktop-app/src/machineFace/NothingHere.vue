<!-- In the editor's place when no sandbox on this computer can open while Intentic is out of reach (local/sandbox.ts): the
     editor would only send the reader to a setup that needs the internet. The window has no frame of its own, so the ways
     off this page are its two buttons. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { EntryHeadline, EntryScreen } from "@intentic/web/entry";

const t = useT();

// Taken from the app's own windows only, as the offline page's are (offline.html).
const go = (link: string): void => {
    globalThis.location.href = link;
};
</script>

<template>
    <EntryScreen>
        <EntryHeadline :beats="[t(`desktop.machineFace.nothingHere`)]" />
        <p class="mt-3 max-w-[40ch] text-balance text-base text-muted">{{ t(`desktop.machineFace.nothingHereBody`) }}</p>
        <div class="mt-7 flex flex-wrap justify-center gap-2">
            <Button tier="accent" :label="t(`desktop.machineFace.thisComputer`)" @click="go(`intentic://launcher?to=files`)">
                <template #icon><Icon name="arrow-left" /></template>
            </Button>
            <Button tier="boring" :label="t(`ui.action.close`)" @click="go(`intentic://window?do=close`)" />
        </div>
    </EntryScreen>
</template>
