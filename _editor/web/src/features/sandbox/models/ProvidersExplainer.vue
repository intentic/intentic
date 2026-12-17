<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import { ARROW, AREA_GOOD, BOX, BOX_FADED, LANE } from "../../../components/explainerAtoms";
import { KEY_FILES_READ } from "./providerGrid";

// The (i) beside "All providers": where what you connect is kept, drawn rather than told. A miniature of the grid with
// one tile pressed, opening its panel of accounts and keys; then where those land, this sandbox holding them and the
// platform holding none (the sandbox's own credential store, never the platform's database). For those who may press
// Find API keys (canShip), the press and what it reads: each connected computer's credential files, named one chip per
// file, read only when pressed (useFoundKeys.ts). Brand marks are the app's own (ProviderLogo), never fetched.

const t = useT();
const { label, canShip } = defineProps<{ label: string; canShip: boolean }>();

// Sample tiles; the pressed one is the first. Brand names are the same in every language.
const TILES = [`claude`, `codex`, `gemini`] as const;

const TILE = `relative flex min-w-0 flex-col items-center gap-1 rounded-md border border-line bg-card px-1 py-1.5`;
// A name drawn as a bar: the tile's shape matters here, not its words.
const BAR = `h-1 rounded-full bg-line-strong`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`connect.providerGrid.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The grid in small, one tile pressed, its panel beside it. -->
                <span :class="LANE">{{ t(`connect.providerGrid.explainer.pick`) }}</span>
                <div class="grid grid-cols-[repeat(3,minmax(0,2.5rem))_auto_minmax(0,1fr)] items-center gap-1.5">
                    <span
                        v-for="(tile, index) in TILES"
                        :key="tile"
                        :class="TILE"
                    >
                        <!-- Pressed as the real tile is: its name inked, no frame. -->
                        <ProviderLogo :provider="tile" class="text-sm" :class="index === 0 ? `text-content` : `text-muted`" />
                        <span class="h-1 w-5 rounded-full" :class="index === 0 ? `bg-content` : `bg-line-strong`" />
                        <Icon v-if="index === 0" name="pointer" class="absolute -bottom-1.5 -right-1 text-xs text-content" />
                    </span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <span class="flex min-w-0 flex-col gap-1 rounded-md border border-line bg-card p-1.5 shadow-sm">
                        <span class="flex min-w-0 items-center gap-1 text-2xs text-muted"
                            ><Icon name="user" class="shrink-0 text-subtle" /><span :class="BAR" class="w-14"
                        /></span>
                        <span class="flex min-w-0 items-center gap-1 text-2xs text-muted"
                            ><Icon name="key" class="shrink-0 text-subtle" /><span class="truncate font-mono text-[0.625rem]"
                                >sk-•••• 4f2a</span
                            ></span
                        >
                    </span>
                </div>

                <!-- Where it lands: here, and never there. -->
                <div class="mt-1 grid grid-cols-2 gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="AREA_GOOD" class="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-2xs">
                        <Icon name="lock" class="shrink-0" />
                        <span class="truncate">{{ t(`shared.thisSandbox`) }}</span>
                        <span class="ml-auto flex shrink-0 items-center gap-0.5 text-muted"><Icon name="user" /><Icon name="key" /></span>
                    </span>
                    <span :class="BOX_FADED" class="min-w-0 justify-start px-2 py-1.5">
                        <Icon name="cloud" class="shrink-0" />
                        <span class="truncate">{{ t(`capabilities.categories.platform.label`) }}</span>
                        <span class="ml-auto flex shrink-0 items-center gap-0.5"
                            ><Icon name="times" />{{ t(`connect.providerGrid.explainer.never`) }}</span
                        >
                    </span>
                </div>

                <!-- The press, and the files it reads on each computer: only then. -->
                <div v-if="canShip" class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span :class="BOX"><Icon name="search" class="text-subtle" />{{ t(`connect.connect.foundKeysLook`) }}</span>
                        <span class="flex items-center gap-1 text-2xs text-muted"
                            ><Icon name="pointer" class="text-subtle" />{{ t(`connect.providerGrid.explainer.onPress`) }}</span
                        >
                    </div>
                    <span class="flex min-w-0 items-center gap-1 text-2xs text-muted">
                        <Icon name="desktop" class="shrink-0 text-subtle" /><span class="truncate">{{
                            t(`connect.providerGrid.explainer.eachComputer`)
                        }}</span>
                    </span>
                    <!-- Paths, which no language translates. -->
                    <div class="flex flex-wrap gap-1">
                        <span
                            v-for="file in KEY_FILES_READ"
                            :key="file"
                            class="inline-flex max-w-full items-start gap-1 rounded-sm bg-muted/20 px-1 py-0.5 font-mono text-[0.625rem] leading-tight text-muted"
                        >
                            <Icon name="file" class="shrink-0 text-subtle" /><span class="min-w-0 break-all">{{ file }}</span>
                        </span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`connect.providerGrid.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
