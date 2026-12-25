<!-- What an app's reader fills in. A field shows what the app says it holds, except the one being typed in. Words stand until
     the app has answered all of them: an answer to the letter before must not take the last one back. A number stands until
     its field is left, since one half typed (none, "1.") is not yet the one meant. -->
<script setup lang="ts">
import type { AppPartOf } from "@intentic/sandbox-contract/text/typed-document";
import { Picker, ToggleSwitch, ui } from "@intentic/ui";
import { ref, useId } from "vue";
import { useDocument } from "../documentSeam";

type Field = AppPartOf<"fields">["items"][number];
type Typed = Extract<Field, { readonly type: "text" | "number" }>;
const { items } = defineProps<{ items: readonly Field[] }>();

const { controls } = useDocument();
const base = useId();
const typing = ref<{ readonly id: string; readonly text: string }>();

const shown = (field: Typed): string => {
    const own = field.value === null ? `` : String(field.value);
    const held = typing.value?.id === field.id ? typing.value.text : undefined;
    if (held === undefined) {
        return own;
    }
    return field.type === `number` || controls?.isBehind() === true ? held : own;
};
const type = (field: Typed, event: Event): void => {
    const { value: text } = event.target as HTMLInputElement | HTMLTextAreaElement;
    typing.value = { id: field.id, text };
    if (field.type === `text`) {
        controls?.change(field.id, text);
        return;
    }
    controls?.change(field.id, text === `` ? null : Number(text));
};
const isOff = (): boolean => controls?.isRunning() !== true;
</script>

<template>
    <div class="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] items-center gap-x-6 gap-y-2 text-xs">
        <template v-for="field in items" :key="field.id">
            <label :for="`${base}-${field.id}`" class="wrap-anywhere text-muted">{{ field.label }}</label>
            <ToggleSwitch
                v-if="field.type === `switch`"
                :input-id="`${base}-${field.id}`"
                :model-value="field.value"
                :disabled="isOff()"
                @update:model-value="controls?.change(field.id, $event)"
            />
            <Picker
                v-else-if="field.type === `choice`"
                :id="`${base}-${field.id}`"
                :model-value="field.value"
                :options="field.options"
                :aria-label="field.label"
                :disabled="isOff()"
                class="ui-field-sm w-full max-w-64"
                @update:model-value="controls?.change(field.id, $event ?? null)"
            />
            <textarea
                v-else-if="field.type === `text` && (field.lines ?? 1) > 1"
                :id="`${base}-${field.id}`"
                :rows="field.lines"
                :value="shown(field)"
                :disabled="isOff()"
                :class="ui.input({ size: `sm` }, `w-full resize-y`)"
                @input="type(field, $event)"
                @blur="typing = undefined"
            />
            <span v-else class="flex min-w-0 items-center gap-2">
                <input
                    :id="`${base}-${field.id}`"
                    :type="field.type"
                    :step="field.type === `number` ? `any` : undefined"
                    :value="shown(field)"
                    :disabled="isOff()"
                    :class="ui.input({ size: `sm` }, field.type === `number` ? `w-28 text-right tabular-nums` : `w-full max-w-96`)"
                    @input="type(field, $event)"
                    @blur="typing = undefined"
                />
                <span v-if="field.type === `number` && field.unit !== undefined" class="text-muted">{{ field.unit }}</span>
            </span>
        </template>
    </div>
</template>
