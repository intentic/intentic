<script setup lang="ts">
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type Directive, ref, useId } from "vue";
import type { OsLogin } from "../../../osSettings";

// A NAME AND A PASSWORD for a printer or a scanner that asks for them, under the row it is about. Both go to the app at the
// press, which hands the password to ic on its standard input; the name stays here, to be put right after a refusal.

const t = useT();
const {
    name,
    said = false,
    wrong = false,
    busy = false,
} = defineProps<{
    /** What asks. */
    name: string;
    /** Its row says already that it does. */
    said?: boolean;
    /** It refused the last ones. */
    wrong?: boolean;
    busy?: boolean;
}>();
const emit = defineEmits<{ login: [OsLogin]; cancel: [] }>();

const user = ref(``);
const password = ref(``);
const reveal = ref(false);
const ready = computed(() => user.value.trim() !== `` && password.value !== `` && !busy);
// The field takes the keys as it appears: the press that brought it up was the reader's way of saying they will type.
const vFocus: Directive<HTMLInputElement> = { mounted: (field) => field.focus() };
const id = useId();

const send = (): void => {
    if (!ready.value) {
        return;
    }
    const given = password.value;
    password.value = ``;
    emit(`login`, { user: user.value.trim(), password: given });
};
</script>

<template>
    <form class="flex max-w-md flex-col gap-2 pb-1" data-sign-in @submit.prevent="send" @keydown.esc.stop="emit(`cancel`)">
        <p v-if="wrong || !said" class="text-2xs text-pretty" :class="wrong ? `text-warning` : `text-muted`" role="status">
            {{ t(wrong ? `desktop.os.signIn.wrong` : `desktop.os.signIn.asks`, { name }) }}
        </p>
        <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
            <label :for="`${id}-user`" class="text-2xs text-muted">{{ t(`desktop.os.signIn.user`) }}</label>
            <input :id="`${id}-user`" v-model="user" v-focus type="text" maxlength="120" autocomplete="off" spellcheck="false" :class="ui.input({ size: `sm` })" />
            <label :for="`${id}-password`" class="text-2xs text-muted">{{ t(`desktop.os.signIn.password`) }}</label>
            <span class="flex items-center gap-1">
                <input
                    :id="`${id}-password`"
                    v-model="password"
                    :type="reveal ? `text` : `password`"
                    maxlength="512"
                    autocomplete="off"
                    :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)"
                />
                <button type="button" :class="ui.iconButton({ size: `sm`, on: reveal })" :aria-pressed="reveal" :aria-label="t(`desktop.os.network.show`)" @click="reveal = !reveal">
                    <Icon :name="reveal ? `eye-slash` : `eye`" />
                </button>
            </span>
        </div>
        <div class="flex items-center justify-end gap-2">
            <Button size="small" tier="quiet" :label="t(`ui.action.cancel`)" :disabled="busy" @click="emit(`cancel`)" />
            <Button size="small" tier="accent" type="submit" :label="t(`desktop.os.signIn.submit`)" :loading="busy" :disabled="!ready" />
        </div>
    </form>
</template>
