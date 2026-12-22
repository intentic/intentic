<script setup lang="ts">
import { Button, Picker, Row, RowGroup, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type Directive, ref } from "vue";
import { idleOptionsOf, lock, lockChanging, lockError, setLockIdle, setPin, turnLockOff, validPin } from "../device/intenticOs/screen/security";
import SettingFailure from "./SettingFailure.vue";

// THE SCREEN LOCK: the PIN that opens it, set and changed under its own row, and how long the screen waits with nobody at
// it before it asks for it.

const t = useT();

const editing = ref(false);
const pin = ref(``);
const again = ref(``);
const matches = computed(() => pin.value === again.value);
// The field takes the keys as it appears: the press that brought it up was the reader's way of saying they will type.
const vFocus: Directive<HTMLInputElement> = { mounted: (field) => field.focus() };

const stop = (): void => {
    editing.value = false;
    pin.value = ``;
    again.value = ``;
};
const save = async (): Promise<void> => {
    if (!validPin(pin.value) || !matches.value) {
        return;
    }
    // Out of the page at the press, whether ic takes it or not.
    const given = pin.value;
    stop();
    if (!(await setPin(given))) {
        editing.value = true;
    }
};

const waits = computed(() =>
    lock.value === undefined ? [] : idleOptionsOf(lock.value.idleMinutes, (minutes) => t(`desktop.os.security.minutes`, { count: minutes }, minutes)),
);
const pickWait = (minutes: string | undefined): void => {
    if (minutes !== undefined && Number(minutes) !== lock.value?.idleMinutes) {
        void setLockIdle(Number(minutes));
    }
};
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
                <!-- Typed here and out of this page at the press: the app hands it to ic on its standard input. Escape puts the
                     form away, not the window it stands in. -->
                <template v-if="editing" #below>
                    <form class="flex max-w-80 flex-col gap-2 pb-1" @submit.prevent="save" @keydown.esc.stop.prevent="stop">
                        <input
                            v-model="pin"
                            v-focus
                            type="password"
                            inputmode="numeric"
                            autocomplete="new-password"
                            maxlength="12"
                            :placeholder="t(`desktop.os.security.new`)"
                            :aria-label="t(`desktop.os.security.new`)"
                            :class="ui.input({ size: `sm` }, `w-full`)"
                        />
                        <input
                            v-model="again"
                            type="password"
                            inputmode="numeric"
                            autocomplete="new-password"
                            maxlength="12"
                            :placeholder="t(`desktop.os.security.repeat`)"
                            :aria-label="t(`desktop.os.security.repeat`)"
                            :class="ui.input({ size: `sm` }, `w-full`)"
                        />
                        <div class="flex items-center justify-end gap-2">
                            <p class="me-auto text-2xs" :class="again !== `` && !matches ? `text-warning` : `text-subtle`">
                                {{ again !== `` && !matches ? t(`desktop.os.security.mismatch`) : t(`desktop.os.security.pinHint`) }}
                            </p>
                            <Button type="button" size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="stop" />
                            <Button
                                type="submit"
                                size="small"
                                tier="accent"
                                :disabled="lockChanging || !validPin(pin) || !matches"
                                :label="t(`desktop.os.security.savePin`)"
                            />
                        </div>
                    </form>
                </template>
            </Row>
            <Row v-if="lock.enabled" :title="t(`desktop.os.security.idle`)">
                <template #control>
                    <Picker
                        :model-value="String(lock.idleMinutes)"
                        :options="waits"
                        variant="ghost"
                        class="shrink-0"
                        :disabled="lockChanging"
                        :aria-label="t(`desktop.os.security.idle`)"
                        :header="t(`desktop.os.security.idle`)"
                        @update:model-value="pickWait"
                    />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
