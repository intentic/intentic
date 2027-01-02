<script setup lang="ts">
import { Button, Row, RowGroup, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { keepScreenHistory, screenHistory, screenHistoryError } from "../device/intenticOs/screen/screenHistory";
import { lock, lockChanging, lockError, turnLockOff } from "../device/intenticOs/screen/security";
import PinFields from "./PinFields.vue";
import ScreenHistoryHint from "./ScreenHistoryHint.vue";
import SettingFailure from "./SettingFailure.vue";

// WHO SEES THE SCREEN: the PIN that opens it, set and changed under its own row, and whether an agent that may see it can
// look back. When the screen locks is when it goes dark, which the Power section says.

const t = useT();
const editing = ref(false);
</script>

<template>
    <div class="flex flex-col gap-6">
        <SettingFailure v-model="lockError" :title="t(`desktop.os.security.didntChange`)" />
        <RowGroup v-if="lock" :aria-busy="lockChanging">
            <Row :title="t(`desktop.os.security.pin`)" :description="lock.enabled ? t(`desktop.os.security.on`) : t(`desktop.os.security.off`)">
                <template v-if="!editing" #control>
                    <Button
                        v-if="lock.enabled"
                        size="small"
                        tier="quiet"
                        :disabled="lockChanging"
                        :label="t(`desktop.os.security.turnOff`)"
                        @click="turnLockOff"
                    />
                    <Button
                        size="small"
                        :tier="lock.enabled ? `boring` : `accent`"
                        :disabled="lockChanging"
                        :label="lock.enabled ? t(`desktop.os.security.change`) : t(`desktop.os.security.set`)"
                        @click="editing = true"
                    />
                </template>
                <template v-if="editing" #below>
                    <PinFields class="max-w-80 pb-1" :away="t(`ui.action.cancel`)" @set="editing = false" @away="editing = false" />
                </template>
            </Row>
        </RowGroup>
        <SettingFailure v-model="screenHistoryError" :title="t(`desktop.os.security.history.didntChange`)" />
        <RowGroup v-if="screenHistory !== undefined">
            <Row as="label" :title="t(`desktop.os.security.history.title`)">
                <template #hint><ScreenHistoryHint /></template>
                <template #control>
                    <ToggleSwitch class="ui-switch-sm" :model-value="screenHistory" @update:model-value="keepScreenHistory" />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
