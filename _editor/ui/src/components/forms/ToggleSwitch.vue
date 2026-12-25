<!-- The on/off switch, in PrimeVue's classes (`.p-toggleswitch`: its sheet is loaded in plugin.ts, primeng.css dresses it) but not its component, which cost ~200µs of script a switch, five times the row it sits in: see Button.vue. -->
<script setup lang="ts">
import { ref, watch } from "vue";

defineOptions({ inheritAttrs: false });

const {
    modelValue,
    disabled = false,
    readonly = false,
} = defineProps<{
    modelValue?: boolean | undefined;
    disabled?: boolean | undefined;
    readonly?: boolean | undefined;
    invalid?: boolean | undefined;
    /** The id of the input, for a `<label for>`. */
    inputId?: string | undefined;
    name?: string | undefined;
    tabindex?: number | string | undefined;
    ariaLabel?: string | undefined;
    ariaLabelledby?: string | undefined;
}>();
const emit = defineEmits<{ "update:modelValue": [value: boolean]; change: [event: Event]; focus: [event: FocusEvent]; blur: [event: FocusEvent] }>();

// Its own copy, so a press shows at once wherever the answer has to travel first; what the caller says next wins.
const on = ref(modelValue === true);
watch(
    () => modelValue,
    (value) => {
        on.value = value === true;
    },
);
// Reconciles optimistic state if an async save finishes (releasing `disabled`) without changing the parent's model.
watch(
    () => disabled,
    (now, was) => {
        if (was && !now) {
            on.value = modelValue === true;
        }
    },
);
// HTML checkboxes ignore `readonly`, so block clicks/Space before the browser mutates `input.checked`.
const onClick = (event: MouseEvent): void => {
    if (disabled || readonly) {
        event.preventDefault();
    }
};
const flip = (event: Event): void => {
    if (disabled || readonly) {
        (event.target as HTMLInputElement).checked = on.value;
        return;
    }
    on.value = !on.value;
    emit(`update:modelValue`, on.value);
    emit(`change`, event);
};
</script>

<template>
    <div
        class="p-toggleswitch p-component"
        :class="{ 'p-toggleswitch-checked': on, 'p-disabled': disabled, 'p-invalid': invalid }"
        v-bind="$attrs"
        style="position: relative"
    >
        <input
            :id="inputId"
            type="checkbox"
            role="switch"
            class="p-toggleswitch-input"
            :name="name"
            :checked="on"
            :tabindex="tabindex"
            :disabled="disabled"
            :readonly="readonly"
            :aria-checked="on"
            :aria-labelledby="ariaLabelledby"
            :aria-label="ariaLabel"
            :aria-invalid="invalid || undefined"
            @click="onClick"
            @focus="emit(`focus`, $event)"
            @blur="emit(`blur`, $event)"
            @change="flip"
        />
        <div class="p-toggleswitch-slider">
            <div class="p-toggleswitch-handle"><slot name="handle" :checked="on" /></div>
        </div>
    </div>
</template>
