<script setup lang="ts">
import type { IntenticOsDisplay } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button, Notice, Picker, type PickerOption, Row, RowGroup, SegmentedControl, ToggleSwitch, useNow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { brightness, brightnessError } from "../device/intenticOs/brightness";
import BrightnessSlider from "../device/intenticOs/BrightnessSlider.vue";
import {
    modeForRate,
    modeForSize,
    percentOf,
    rateKeyOf,
    rateLabelOf,
    recommendedOf,
    resolutionKeyOf,
    resolutionsOf,
    scaleKeyOf,
    scalesFor,
    screenNameOf,
} from "../device/intenticOs/displayCard";
import { games, gamesError, setGames } from "../device/intenticOs/games";
import {
    arrangeDisplays,
    displayChanging,
    displayError,
    displays,
    displayTrial,
    identifyDisplays,
    keepDisplay,
    setDisplay,
    undoDisplay,
} from "../device/intenticOs/settings";
import GameHint from "./GameHint.vue";
import ScreenMap, { type MappedScreen } from "./ScreenMap.vue";
import SettingFailure from "./SettingFailure.vue";

// THE SCREENS: how they stand beside each other where there is more than one (ScreenMap.vue), and each by what a person calls it, how big text and apps are drawn on it, its resolution and how often it
// redraws, how bright a laptop's own is, and what it does in a game (games.ts). A change of the rest is on trial: it goes back by itself unless the reader keeps it, since a screen that went black cannot
// be read to undo it.

const t = useT();

const screens = computed(() => displays.value?.outputs ?? []);
const now = useNow(() => displayTrial.value !== undefined);
const secondsLeft = computed(() => (displayTrial.value === undefined ? 0 : Math.max(0, Math.ceil((displayTrial.value.endsAt - now.value) / 1000))));

const nameOf = (display: IntenticOsDisplay, index: number): string => {
    const name = screenNameOf(display);
    if (name.kind === `builtIn`) {
        return t(`desktop.os.display.builtIn`);
    }
    return name.kind === `named` ? name.name : t(`desktop.os.display.numbered`, { number: index + 1 });
};

/** The screens in use that stand somewhere, which an ic from before 2027 does not say. One alone stands beside nothing. */
const mapped = computed<readonly MappedScreen[]>(() => {
    const stand = screens.value.flatMap((display, index) =>
        display.enabled && display.place !== undefined
            ? [{ name: display.name, number: index + 1, label: nameOf(display, index), place: display.place }]
            : [],
    );
    return stand.length > 1 ? stand : [];
});
const headingOf = (display: IntenticOsDisplay, index: number): string =>
    mapped.value.length === 0 ? nameOf(display, index) : t(`desktop.os.display.numberedName`, { number: index + 1, name: nameOf(display, index) });

const sectionOf = (name: string): string => `screen-${name}`;
const shows = (name: string): void => document.getElementById(sectionOf(name))?.scrollIntoView({ block: `start`, behavior: `smooth` });

const sizeOptions = (display: IntenticOsDisplay): PickerOption[] => {
    const recommended = recommendedOf(display);
    return resolutionsOf(display).map((size) => {
        const label = t(`desktop.os.display.size`, { width: size.width, height: size.height });
        return size.key === recommended ? { value: size.key, label, description: t(`desktop.os.display.recommended`) } : { value: size.key, label };
    });
};
const rateOptions = (display: IntenticOsDisplay): PickerOption[] => {
    const current = display.current;
    const size = current === null ? undefined : resolutionsOf(display).find((each) => each.key === resolutionKeyOf(current));
    return (size?.rates ?? []).map((rate) => ({ value: rateKeyOf(rate), label: t(`desktop.os.display.rateValue`, { rate: rateLabelOf(rate) }) }));
};
const scaleOptions = (display: IntenticOsDisplay): readonly PickerOption[] =>
    scalesFor(display.scale).map((scale) => ({
        value: String(percentOf(scale)),
        label: t(`desktop.os.display.percent`, { percent: percentOf(scale) }),
    }));

const pickSize = (display: IntenticOsDisplay, key: string | undefined): void => {
    const mode = key === undefined ? undefined : modeForSize(display, key);
    if (mode !== undefined && (display.current === null || key !== resolutionKeyOf(display.current))) {
        void setDisplay(display.name, { mode });
    }
};
const pickRate = (display: IntenticOsDisplay, key: string | undefined): void => {
    const mode = key === undefined ? undefined : modeForRate(display, key);
    if (mode !== undefined && (display.current === null || key !== rateKeyOf(display.current.refresh))) {
        void setDisplay(display.name, { mode });
    }
};
const pickScale = (display: IntenticOsDisplay, value: string): void => {
    const scale = scalesFor(display.scale).find((each) => String(percentOf(each)) === value);
    if (scale !== undefined && value !== scaleKeyOf(display.scale)) {
        void setDisplay(display.name, { scale });
    }
};
const inGames = (display: IntenticOsDisplay) => games.value?.screens.find((screen) => screen.name === display.name);
const held = computed(() => displayChanging.value !== undefined);
</script>

<template>
    <div class="flex flex-col gap-6" :aria-busy="held">
        <!-- ON TRIAL: kept at a press, else put back by itself when the time is up. In sight wherever the list is scrolled. -->
        <Notice v-if="displayTrial" tone="info" icon="screen" class="sticky top-0 z-10 items-center text-xs">
            <span class="min-w-0 flex-1">{{ t(`desktop.os.display.trial`, { count: secondsLeft }, secondsLeft) }}</span>
            <template #actions>
                <Button size="small" tier="quiet" :label="t(`desktop.os.display.undo`)" @click="undoDisplay" />
                <Button tier="accent" size="small" :label="t(`desktop.os.display.keep`)" @click="keepDisplay" />
            </template>
        </Notice>
        <SettingFailure v-model="displayError" :title="t(`desktop.os.display.didntChange`)" />
        <SettingFailure v-model="brightnessError" :title="t(`desktop.os.brightness.didntChange`)" />
        <SettingFailure v-model="gamesError" :title="t(`desktop.os.games.didntChange`)" />

        <ScreenMap v-if="mapped.length > 0" :screens="mapped" @arrange="arrangeDisplays" @pick="shows" @identify="identifyDisplays" />

        <RowGroup v-for="(display, index) in screens" :id="sectionOf(display.name)" :key="display.name" :label="headingOf(display, index)">
            <Row v-if="!display.enabled || !display.current" :title="t(`desktop.os.display.off`)" />
            <template v-else>
                <Notice v-if="display.loweredFrom" tone="warning" class="m-2 text-xs">
                    {{
                        t(`desktop.os.display.lowered`, {
                            width: display.loweredFrom.width,
                            height: display.loweredFrom.height,
                            rate: rateLabelOf(display.loweredFrom.refresh),
                        })
                    }}
                </Notice>
                <Notice v-else-if="display.halfColours" tone="info" class="m-2 text-xs">
                    {{ t(`desktop.os.display.halfColours`, { rate: rateLabelOf(display.current.refresh) }) }}
                </Notice>
                <Row v-if="brightness?.panel === display.name" :title="t(`desktop.os.brightness.title`)">
                    <template #control><BrightnessSlider class="w-60 max-w-full" /></template>
                </Row>
                <Row v-if="display.scale !== null" :title="t(`desktop.os.display.scale`)">
                    <template #control>
                        <SegmentedControl
                            :class="held && `pointer-events-none opacity-60`"
                            :options="scaleOptions(display)"
                            :model-value="String(percentOf(display.scale))"
                            @update:model-value="(value) => pickScale(display, value)"
                        />
                    </template>
                </Row>
                <Row :title="t(`desktop.os.display.resolution`)">
                    <template #control>
                        <span v-if="sizeOptions(display).length < 2" class="shrink-0 text-sm">
                            {{ t(`desktop.os.display.size`, { width: display.current.width, height: display.current.height }) }}
                        </span>
                        <Picker
                            v-else
                            :model-value="resolutionKeyOf(display.current)"
                            :options="sizeOptions(display)"
                            variant="ghost"
                            class="shrink-0"
                            :disabled="held"
                            :aria-label="t(`desktop.os.display.resolution`)"
                            :header="t(`desktop.os.display.resolution`)"
                            @update:model-value="(key) => pickSize(display, key)"
                        />
                    </template>
                </Row>
                <Row v-if="rateOptions(display).length > 1" :title="t(`desktop.os.display.rate`)">
                    <template #control>
                        <Picker
                            :model-value="rateKeyOf(display.current.refresh)"
                            :options="rateOptions(display)"
                            variant="ghost"
                            class="shrink-0"
                            :disabled="held"
                            :aria-label="t(`desktop.os.display.rate`)"
                            :header="t(`desktop.os.display.rate`)"
                            @update:model-value="(key) => pickRate(display, key)"
                        />
                    </template>
                </Row>
                <Row
                    v-if="inGames(display)?.adaptiveSync.available"
                    as="label"
                    :title="t(`desktop.os.games.adaptiveSync`)"
                >
                    <template #hint><GameHint of="adaptiveSync" /></template>
                    <template #control>
                        <ToggleSwitch
                            class="ui-switch-sm"
                            :model-value="inGames(display)?.adaptiveSync.on === true"
                            @update:model-value="(on: boolean) => setGames({ screen: display.name, adaptiveSync: on })"
                        />
                    </template>
                </Row>
                <Row v-if="inGames(display)" as="label" :title="t(`desktop.os.games.tearing`)">
                    <template #hint><GameHint of="tearing" /></template>
                    <template #control>
                        <ToggleSwitch
                            class="ui-switch-sm"
                            :model-value="inGames(display)?.tearing === true"
                            @update:model-value="(on: boolean) => setGames({ screen: display.name, tearing: on })"
                        />
                    </template>
                </Row>
            </template>
        </RowGroup>
    </div>
</template>
