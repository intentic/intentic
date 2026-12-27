<script setup lang="ts">
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type Directive, ref } from "vue";
import { lockChanging, setPin, validPin } from "../device/intenticOs/screen/security";

// A NEW PIN, typed twice: under its row in System settings (LockPane.vue), and asked of the first person at the screen
// (PinQuestion.vue). It is out of the page at the press, whether ic takes it or not.

const t = useT();
const { away } = defineProps<{ away: string }>();
const emit = defineEmits<{
    /** There is a PIN now. */
    set: [];
    /** The press beside Save, or Escape. */
    away: [];
}>();

const pin = ref(``);
const again = ref(``);
const matches = computed(() => pin.value === again.value);
// The field takes the keys as it appears: the press that brought it up was the reader's way of saying they will type.
const vFocus: Directive<HTMLInputElement> = { mounted: (field) => field.focus() };

const save = async (): Promise<void> => {
    if (!validPin(pin.value) || !matches.value) {
        return;
    }
    const given = pin.value;
    pin.value = ``;
    again.value = ``;
    if (await setPin(given)) {
        emit(`set`);
    }
};
</script>

<template>
    <!-- Escape puts the form away, not the window it stands in. -->
    <form class="flex flex-col gap-2" @submit.prevent="save" @keydown.esc.stop.prevent="emit(`away`)">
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
        <p class="text-2xs" :class="again !== `` && !matches ? `text-warning` : `text-subtle`">
            {{ again !== `` && !matches ? t(`desktop.os.security.mismatch`) : t(`desktop.os.security.pinHint`) }}
        </p>
        <div class="flex items-center justify-end gap-2">
            <Button type="button" size="small" tier="quiet" :disabled="lockChanging" :label="away" @click="emit(`away`)" />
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
