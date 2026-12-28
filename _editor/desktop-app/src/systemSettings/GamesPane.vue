<script setup lang="ts">
import { IntenticOsComesFirstSchema } from "@intentic/sandbox-contract/schemas/intentic-os-games";
import { Picker, type PickerOption, Row, RowGroup, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { games, gamesError, setGames } from "../device/intenticOs/games";
import GameHint from "./GameHint.vue";
import SettingFailure from "./SettingFailure.vue";

// WHAT A GAME IN FRONT GETS (games.ts): which window's sandbox comes before the others, and the computer's full power while
// one fills the screen. What a screen does in a game is among the screens (DisplaysPane.vue).

const t = useT();

const FIRST = [`off`, `fullscreen`, `front`] as const;
const firsts = computed<PickerOption[]>(() => FIRST.map((value) => ({ value, label: t(`desktop.os.games.first.${value}`) })));
const pickFirst = (value: string | undefined): void => {
    const first = IntenticOsComesFirstSchema.safeParse(value);
    if (first.success && first.data !== games.value?.first) {
        void setGames({ first: first.data });
    }
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <SettingFailure v-model="gamesError" :title="t(`desktop.os.games.didntChange`)" />
        <RowGroup v-if="games">
            <Row :title="t(`desktop.os.games.title`)">
                <template #hint><GameHint of="priority" /></template>
                <template #control>
                    <Picker
                        :model-value="games.first"
                        :options="firsts"
                        variant="ghost"
                        class="shrink-0"
                        :aria-label="t(`desktop.os.games.title`)"
                        :header="t(`desktop.os.games.title`)"
                        @update:model-value="pickFirst"
                    />
                </template>
            </Row>
        </RowGroup>
        <RowGroup v-if="games && (games.fullPower.available || games.nvidiaBoost.available)" :label="t(`desktop.os.games.onMains`)">
            <Row v-if="games.fullPower.available" as="label" :title="t(`desktop.os.games.fullPower`)">
                <template #hint><GameHint of="fullPower" /></template>
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="games.fullPower.on"
                        @update:model-value="(on: boolean) => setGames({ fullPower: on })"
                    />
                </template>
            </Row>
            <Row v-if="games.nvidiaBoost.available" as="label" :title="t(`desktop.os.games.boost`)">
                <template #hint><GameHint of="boost" /></template>
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="games.nvidiaBoost.on"
                        @update:model-value="(on: boolean) => setGames({ nvidiaBoost: on })"
                    />
                </template>
            </Row>
        </RowGroup>
        <RowGroup v-if="games" :label="t(`desktop.os.games.inFullScreen`)">
            <Row as="label" :title="t(`desktop.os.games.relaxSplitLocks`)">
                <template #hint><GameHint of="splitLocks" /></template>
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="games.relaxSplitLocks"
                        @update:model-value="(on: boolean) => setGames({ relaxSplitLocks: on })"
                    />
                </template>
            </Row>
            <!-- allow(row-lines): it loses data, so it is said before the switch is turned on and not only on a card. -->
            <Row as="label" :title="t(`desktop.os.games.stopHung`)" :description="t(`desktop.os.games.progressLost`)">
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="games.stopHung"
                        @update:model-value="(on: boolean) => setGames({ stopHung: on })"
                    />
                </template>
            </Row>
        </RowGroup>
        <RowGroup v-if="games" :label="t(`desktop.os.games.afterRestart`)">
            <Row as="label" :title="t(`desktop.os.games.hdmiAwake`)">
                <template #hint><GameHint of="hdmi" /></template>
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="games.hdmiAwake"
                        @update:model-value="(on: boolean) => setGames({ hdmiAwake: on })"
                    />
                </template>
            </Row>
            <Row as="label" :title="t(`desktop.os.games.fastBluetooth`)">
                <template #hint><GameHint of="bluetooth" /></template>
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="games.fastBluetooth"
                        @update:model-value="(on: boolean) => setGames({ fastBluetooth: on })"
                    />
                </template>
            </Row>
            <Row as="label" :title="t(`desktop.os.games.disableErtm`)">
                <template #hint><GameHint of="ertm" /></template>
                <template #control>
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="games.disableErtm"
                        @update:model-value="(on: boolean) => setGames({ disableErtm: on })"
                    />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
