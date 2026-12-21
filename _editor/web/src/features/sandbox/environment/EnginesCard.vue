<script setup lang="ts">
import { Await, BrandMark, Button, Notice, Picker, type PickerOption, Row, RowGroup, StatusBadge, ui } from "@intentic/ui";
import EnginesOutline from "./EnginesOutline.vue";
import { useEngines } from "./useEngines";
import { useTier } from "../../../client/sandbox/useTier";
import { engineVisual } from "./engineVisual";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { accessWords } from "../../../client/sandbox/access/accessWords";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

// Agent engines this sandbox runs, and where each version comes from (the image bake vs. this machine's
// store). Each row shows what's running, its channel (recommended/latest/pinned/image), and a revert.
// Changing a channel is owner-only; a viewer still sees the running versions. Where each engine takes its versions from
// and the way back are the page's Advanced side (SandboxEnvironment.vue); Simple is each version and its update.

const t = useT();
const advanced = usePageAdvanced();

const { canShip: canOperate } = useTier();
// Below maintainer the card is read: where each engine gets its version stays as words, and nothing offers to change it.
const maintainersOnly = computed(() => accessWords({ kind: `tier`, floor: `maintainer` }).short);
const channelLabel = (kind: string): string | undefined => CHANNELS.value.find((option) => option.value === kind)?.label;
// The channel an engine follows, as a tag in Simple, where the picker is hidden. Only off Recommended: a choice the owner
// made is worth seeing, the default is not. Image is left out, the source tag already says "from image".
const followed = (kind: string): PickerOption<string> | undefined =>
    kind === `blessed` || kind === `image` ? undefined : CHANNELS.value.find((option) => option.value === kind);
// A version swap is a download and an install, and runs in the operations ledger (useEngines.ts): the row holding this
// card keeps its mark while the reader is off reading something else, and an install that ends unwatched leaves a receipt.
const {
    engines,
    updatable,
    query,
    isFetching,
    loaded,
    isAnyBusy,
    updatingAll,
    actionNotice,
    isEngineUpdating,
    isEngineReverting,
    isEngineBusy,
    setChannel,
    update,
    revert,
    updateAll,
} = useEngines();

const CHANNELS = computed((): readonly PickerOption<`blessed` | `latest` | `pinned` | `image`>[] => [
    {
        label: t(`sandbox.enginesCard.recommended`),
        value: `blessed`,
        icon: `check`,
        hint: t(`sandbox.enginesCard.intenticTestedUpdatesIn`),
    },
    {
        label: t(`sandbox.words.latest`),
        value: `latest`,
        icon: `download`,
        hint: t(`sandbox.enginesCard.upstreamsNewestRelease`),
    },
    { label: t(`sandbox.enginesCard.pinned`), value: `pinned`, icon: `lock`, hint: t(`sandbox.enginesCard.freezeRunningVersion`) },
    { label: t(`sandbox.words.image`), value: `image`, icon: `box`, hint: t(`sandbox.enginesCard.imageCopyOnly`) },
]);
</script>

<template>
    <!-- The whole card is what waits, drawn as it last looked in this sandbox: the rows sit straight in the group, so
         nothing smaller than the group can hold their imprint. -->
    <Await :of="loaded" imprint="sandbox.environment.engines" :label="t(`sandbox.enginesCard.readingSandboxsAgentEngines`)">
        <template #fallback>
            <!-- Until it has been seen once: the header with its refresh, over rows shaped as an engine's (EnginesOutline.vue). -->
            <div role="status" aria-busy="true" :aria-label="t(`sandbox.enginesCard.readingSandboxsAgentEngines`)">
                <EnginesOutline>
                    <template #actions>
                        <button
                            type="button"
                            :class="ui.iconButton()"
                            :aria-label="t(`ui.action.refresh`)"
                            v-tooltip.top="t(`ui.action.refresh`)"
                            @click="query.refetch()"
                        >
                            <Icon name="refresh" class="text-sm" :spin="isFetching" />
                        </button>
                    </template>
                </EnginesOutline>
            </div>
        </template>
        <RowGroup data-setting="environment-engines" :label="t(`sandbox.enginesCard.agentEngines`)">
            <template #actions>
                <div class="flex flex-wrap items-center justify-end gap-2">
                    <Button
                        tier="boring"
                        v-if="canOperate && updatable.length > 0"
                        size="small"
                        :loading="updatingAll"
                        :disabled="isAnyBusy"
                        :label="t(`sandbox.enginesCard.updateAll`)"
                        @click="updateAll()"
                    />
                    <StatusBadge
                        v-if="updatable.length"
                        variant="primary"
                        icon="arrow-up"
                        :label="t(`sandbox.enginesCard.updates`, { count: updatable.length }, updatable.length)"
                    />
                    <button
                        type="button"
                        :class="ui.iconButton()"
                        :aria-label="t(`ui.action.refresh`)"
                        v-tooltip.top="t(`ui.action.refresh`)"
                        @click="query.refetch()"
                    >
                        <Icon name="refresh" class="text-sm" :spin="isFetching" />
                    </button>
                </div>
            </template>

            <Row v-for="engine in engines" :key="engine.id">
                <template #lead="{ mark }">
                    <BrandMark plain :size="mark" :name="engine.label" :logo="engineVisual(engine.id).logo" :icon="engineVisual(engine.id).icon" />
                </template>
                <template #title>
                    <span class="min-w-0 truncate text-xs">{{ engine.label }}</span>
                </template>
                <!-- The version, then where it came from and the channel it follows when that isn't Recommended: tags in the
                     row's own line, so the name stands alone. -->
                <template #description>
                    <span v-if="engine.running.version" class="flex min-w-0 flex-wrap items-center gap-x-3">
                        <span class="font-mono">{{ engine.running.version }}</span>
                        <StatusBadge
                            v-if="engine.running.source === `store`"
                            variant="neutral"
                            icon="download"
                            size="xs"
                            :label="t(`sandbox.enginesCard.installed`)"
                        />
                        <StatusBadge v-else variant="neutral" icon="box" size="xs" :label="t(`sandbox.enginesCard.image`)" />
                        <StatusBadge
                            v-if="!advanced && followed(engine.channel.kind)"
                            variant="neutral"
                            size="xs"
                            :icon="followed(engine.channel.kind)?.icon"
                            :label="followed(engine.channel.kind)?.label"
                        />
                    </span>
                    <span v-else>{{ t(`sandbox.enginesCard.notInstalledHere`) }}</span>
                </template>
                <template #control>
                    <span v-if="advanced && !canOperate" v-tooltip.top="maintainersOnly" class="shrink-0 text-xs text-muted">{{
                        channelLabel(engine.channel.kind)
                    }}</span>
                    <Picker
                        v-else-if="advanced"
                        :model-value="engine.channel.kind"
                        :options="CHANNELS"
                        variant="ghost"
                        :disabled="isEngineBusy(engine)"
                        class="shrink-0"
                        :aria-label="t(`sandbox.enginesCard.whereGetsVersion`, { label: engine.label })"
                        :header="t(`sandbox.enginesCard.versionSource`, { label: engine.label })"
                        @update:model-value="(kind) => kind !== undefined && setChannel(engine, kind)"
                    />
                    <Button
                        tier="boring"
                        v-if="canOperate && engine.offered"
                        size="small"
                        :loading="isEngineUpdating(engine)"
                        :disabled="isEngineBusy(engine)"
                        :label="t(`sandbox.enginesCard.updateTo`, { version: engine.offered.version })"
                        @click="update(engine)"
                    />
                    <Button
                        v-if="advanced && canOperate && (engine.previous || engine.running.source === `store`)"
                        size="small"
                        tier="boring"
                        :loading="isEngineReverting(engine)"
                        :disabled="isEngineBusy(engine)"
                        :label="
                            engine.previous
                                ? t(`sandbox.enginesCard.backTo`, { previous: engine.previous })
                                : t(`sandbox.enginesCard.backToImagesCopy`)
                        "
                        @click="revert(engine)"
                    />
                </template>
                <template v-if="engine.quarantined.length > 0" #below>
                    <p v-for="refused in engine.quarantined" :key="refused.version" class="text-xs break-words text-muted">
                        {{ t(`sandbox.enginesCard.refused`, { version: refused.version, reason: refused.reason }) }}
                    </p>
                </template>
            </Row>

            <Notice v-if="actionNotice" :of="actionNotice" class="m-3" />
        </RowGroup>
    </Await>
</template>
