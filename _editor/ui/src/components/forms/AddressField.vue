<!-- One address on one line: the browser's address bar, and every place that shows a single URL to read, copy or open.
     Editable and read-only are the same box, so an address looks the same whether it can be changed there or not. -->
<script setup lang="ts">
import CopyButton from "../primitives/CopyButton.vue";
import Icon from "../primitives/Icon.vue";
import { computed, nextTick, ref } from "vue";
import { useT } from "../../i18n/index.js";
import { useAddressShare } from "../../lib/address/shareAddress.js";
import { shownAddress } from "../../lib/address/shownAddress.js";
import { ui } from "../../lib/ui.js";

const {
    value,
    editable = false,
    placeholder = ``,
    copyLabel,
    openLabel,
    openable = false,
    shareTitle,
} = defineProps<{
    // The address shown, and what copy and open act on. Editing never changes it; the caller does, after `submit`.
    value: string;
    // A field to type into: Enter emits `submit` with the text, Escape puts `value` back.
    editable?: boolean;
    placeholder?: string;
    // Accessible names for the copy and open presses, when the generic "Copy" / "Open" say too little.
    copyLabel?: string;
    openLabel?: string;
    // An open-in-new-tab press beside copy, for an address that is a page to visit.
    openable?: boolean;
    // What the link is of: named, a phone with a share sheet has a press for it beside the others.
    shareTitle?: string;
}>();

// `cancel` is Escape: the caller may want the focus somewhere of its own.
const emit = defineEmits<{ submit: [text: string]; cancel: [] }>();

const t = useT();
const share = useAddressShare();
const input = ref<HTMLInputElement | undefined>();
// What the owner has typed since focusing; undefined shows `value`.
const draft = ref<string>();
// Where an address is only read, copied or opened it is the one its owner chose; a bar that is typed into shows where it is.
const address = computed(() => (editable ? value : shownAddress(value)));
const shown = computed(() => draft.value ?? address.value);

// The padlock reads off the real address, never the draft: typing changes nothing until Enter.
const secure = computed((): boolean | undefined => {
    try {
        const url = new URL(address.value);
        if (url.host === ``) {
            return undefined;
        }
        return url.protocol === `https:` || url.protocol === `wss:` ? true : url.protocol === `http:` || url.protocol === `ws:` ? false : undefined;
    } catch {
        // allow(silent-catch): not a URL (empty, about:blank, a bare path) carries no padlock.
        return undefined;
    }
});

// Only openable with a safe http(s) URL so a malformed or non-web string never renders a broken/unsafe href.
const openUrl = computed((): string | undefined => {
    if (!openable || !value) {
        return undefined;
    }
    try {
        const url = new URL(address.value);
        return url.protocol === `https:` || url.protocol === `http:` ? url.href : undefined;
    } catch {
        // allow(silent-catch): non-URL addresses cannot be opened in a new tab.
        return undefined;
    }
});

// Holds the first mouseup right after a focus-induced select so WebKit/Chromium doesn't drop the selection back to a caret.
let holdMouseUp = false;
const selectIfFocused = (): void => {
    const el = input.value;
    if (el !== undefined && el.ownerDocument.activeElement === el) {
        el.select();
    }
};

// Focusing selects the whole address, so a click then Ctrl+C copies it, and typing replaces it.
const onFocus = (): void => {
    if (editable) {
        draft.value = shown.value;
    }
    holdMouseUp = true;
    void nextTick(selectIfFocused);
};

const onMouseUp = (event: MouseEvent): void => {
    if (holdMouseUp) {
        holdMouseUp = false;
        event.preventDefault();
    }
};

const onBlur = (): void => {
    holdMouseUp = false;
    draft.value = undefined;
};

const focus = (): void => {
    if (editable) {
        draft.value = shown.value;
    }
    input.value?.focus();
    void nextTick(selectIfFocused);
};

// Clicking the padlock or frame padding focuses and selects the address too, matching the frame affordance.
const onBoxDown = (event: MouseEvent): void => {
    const view = input.value?.ownerDocument.defaultView ?? window;
    if (event.target instanceof view.Element && event.target.closest(`input, button, a`) === null) {
        event.preventDefault();
        focus();
    }
};

const submit = (): void => {
    const text = draft.value ?? value;
    draft.value = undefined;
    input.value?.blur();
    emit(`submit`, text);
};

const revert = (): void => {
    draft.value = undefined;
    input.value?.blur();
    emit(`cancel`);
};

defineExpose({ focus });
</script>

<template>
    <!-- The shell draws the frame and takes the focus; the field inside is bare, as the design system's inline fields are. -->
    <div class="ui-field-shell group flex min-w-0 items-center gap-1 py-px pl-2 pr-0.5" @mousedown="onBoxDown">
        <Icon
            v-if="secure !== undefined"
            :name="secure ? 'lock' : 'unlock'"
            class="shrink-0 text-3xs"
            :class="secure ? 'text-subtle' : 'text-warning'"
        />
        <input
            ref="input"
            :value="shown"
            type="text"
            spellcheck="false"
            autocomplete="off"
            :readonly="!editable"
            :placeholder="placeholder"
            :aria-label="placeholder || t(`ui.addressField.address`)"
            class="field-bare min-w-0 flex-1 truncate font-mono md:text-xs"
            :class="editable ? '' : 'text-muted focus:text-content'"
            @focus="onFocus"
            @mouseup="onMouseUp"
            @input="draft = ($event.target as HTMLInputElement).value"
            @keydown.enter.prevent="editable && submit()"
            @keydown.esc.prevent="revert"
            @blur="onBlur"
        />
        <!-- In a bar meant for typing, copy stays out of the way until the pointer comes; where reading is the point it
             is always there. -->
        <CopyButton
            v-if="value"
            :text="address"
            class="shrink-0"
            :class="editable ? 'opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100' : ''"
            :aria-label="copyLabel ?? t(`ui.action.copy`)"
            v-tooltip.bottom="copyLabel ?? t(`ui.action.copy`)"
        />
        <a
            v-if="openUrl !== undefined"
            :href="openUrl"
            target="_blank"
            rel="noopener"
            :class="ui.iconButton({ tone: `subtle` }, `shrink-0`)"
            :aria-label="openLabel ?? t(`ui.action.newTab`)"
            v-tooltip.bottom="openLabel ?? t(`ui.action.newTab`)"
        >
            <Icon name="external-link" class="text-2xs" />
        </a>
        <button
            v-if="share !== undefined && shareTitle !== undefined && openUrl !== undefined"
            type="button"
            :class="ui.iconButton({ tone: `subtle` }, `shrink-0`)"
            :aria-label="t(`ui.action.share`)"
            @click="share({ url: value, title: shareTitle })"
        >
            <Icon name="send" class="text-2xs" />
        </button>
    </div>
</template>
