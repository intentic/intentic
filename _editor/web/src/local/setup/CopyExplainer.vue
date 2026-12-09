<script setup lang="ts">
import { Icon, type IconName, InfoHint, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { BOX, BOX_FADED } from "../../components/explainerAtoms";

// The (i) beside "First copy": what the copy leaves behind, drawn as the folder itself. The reader's folder by its own
// name, a few sample entries under it: the ones that go across solid and ticked, the four kinds the sync never takes
// (.git, dependencies, build output, secrets: NOT_SYNCED in desktop-app's project.rs, PROJECT_IGNORES in the sync)
// dashed and pinned to this computer. Entry names are file names, which no language translates.

const t = useT();

const { name } = defineProps<{ name: string }>();

interface Entry {
    readonly name: string;
    readonly icon: IconName;
    readonly copied: boolean;
    readonly note?: string;
}

const ENTRIES = computed((): readonly Entry[] => [
    { name: `src/`, icon: `folder`, copied: true },
    { name: `package.json`, icon: `file`, copied: true },
    { name: `.git/`, icon: `git-branch`, copied: false },
    { name: `node_modules/`, icon: `box`, copied: false },
    { name: `dist/`, icon: `hammer`, copied: false, note: t(`local.project.copyExplainer.buildOutput`) },
    { name: `.env`, icon: `key`, copied: false },
]);

// A branch off the trunk: a short tick from the tree's line to the entry.
const BRANCH = `relative ps-3 before:absolute before:start-0 before:top-1/2 before:w-2 before:border-t before:border-line-strong`;
</script>

<template>
    <InfoHint :label="t(`local.project.copyExplainer.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`local.project.copyExplainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <span class="flex min-w-0 items-center gap-1.5 font-mono text-2xs text-content">
                    <Icon name="folder-open" class="shrink-0 text-subtle" /><span class="truncate">{{ name }}/</span>
                </span>
                <!-- The trunk, and an entry a row: its chip, then where it ends up. -->
                <div class="ms-1.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-s border-line-strong">
                    <template v-for="entry in ENTRIES" :key="entry.name">
                        <span :class="BRANCH" class="flex min-w-0 items-center gap-1.5">
                            <span :class="entry.copied ? BOX : BOX_FADED" class="font-mono"><Icon :name="entry.icon" />{{ entry.name }}</span>
                            <span v-if="entry.note" class="truncate text-[0.625rem] text-subtle">{{ entry.note }}</span>
                        </span>
                        <Icon v-if="entry.copied" name="check" class="justify-self-center" :class="toneInk(`success`)" />
                        <Icon v-else name="desktop" class="justify-self-center text-subtle" />
                    </template>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`local.project.copyExplainer.sample`) }}</figcaption>
            </figure>

            <!-- The two marks, read once. -->
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <span class="flex items-center gap-1.5 text-muted"
                    ><Icon name="check" :class="toneInk(`success`)" />{{ t(`local.project.copyExplainer.copied`) }}</span
                >
                <span class="flex items-center gap-1.5 text-muted"
                    ><Icon name="desktop" class="text-subtle" />{{ t(`local.project.copyExplainer.stays`) }}</span
                >
            </div>
        </div>
    </InfoHint>
</template>
