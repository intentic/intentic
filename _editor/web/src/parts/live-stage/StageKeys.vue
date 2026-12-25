<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { heldKey } from "../../components/heldKey";
import type { ArmedKeys, Modifier, TypedKey } from "../../models/browsers/armedKeys";
import type { PasteEvent } from "../../models/browsers/inputSink";
import { pasteHere } from "../../models/browsers/pasteHere";
import type { StageField } from "../../models/browsers/stageField";
import { useNotifications } from "../../workbench/notifications/notifications";

// The keys a phone's keyboard has not got, over it while it types into a live picture (a browser, a desktop, a
// computer's screen). A modifier is armed for the next key (armedKeys.ts). Nothing here takes the focus, or the keyboard
// under it would go; the one key that does is the last, which is for that.

const { field, armed, pressKey, paste } = defineProps<{
    field: StageField;
    armed: ArmedKeys;
    pressKey: (key: TypedKey) => void;
    paste: (event: PasteEvent) => void;
}>();

const t = useT();
const { warn } = useNotifications();

interface RowKey extends TypedKey {
    readonly label: string;
    // Its name for a screen reader, where the label is a sign.
    readonly name?: string;
    readonly repeats?: true;
}
const keyOf = (code: string, label: string, repeats = false): RowKey => ({ key: code, code, label, ...(repeats ? { repeats: true } : {}) });

const LINE = computed((): readonly RowKey[] => [
    keyOf(`Tab`, t(`terminal.terminalPanel.tab`)),
    keyOf(`Escape`, t(`terminal.terminalPanel.esc`)),
    { ...keyOf(`ArrowLeft`, `←`, true), name: t(`browsers.keys.left`) },
    { ...keyOf(`ArrowUp`, `↑`, true), name: t(`browsers.keys.up`) },
    { ...keyOf(`ArrowDown`, `↓`, true), name: t(`browsers.keys.down`) },
    { ...keyOf(`ArrowRight`, `→`, true), name: t(`browsers.keys.right`) },
]);
const FAR = computed((): readonly RowKey[] => [
    keyOf(`Delete`, t(`browsers.keys.delete`), true),
    keyOf(`Home`, t(`browsers.keys.home`)),
    keyOf(`End`, t(`browsers.keys.end`)),
    keyOf(`PageUp`, t(`browsers.keys.pageUp`), true),
    keyOf(`PageDown`, t(`browsers.keys.pageDown`), true),
]);
const modifierName = (modifier: Modifier): string =>
    modifier === `ctrl` ? t(`terminal.terminalPanel.ctrl`) : modifier === `alt` ? t(`browsers.keys.alt`) : t(`browsers.keys.shift`);

const { hold, press, release } = heldKey((key: RowKey) => pressKey({ key: key.key, code: key.code }));

const pasteNow = async (): Promise<void> => {
    if (!(await pasteHere(field, paste))) {
        warn(t(`terminal.terminalPanel.pasteRefused`));
    }
};

// A press held long enough to be a menu's moves the focus with no mousedown to stop it: handed straight back, the
// keyboard stays.
const giveBack = (event: FocusEvent): void => {
    if (event.relatedTarget === field.sinkEl.value) {
        field.focus();
    }
};

const KEY = `inline-flex h-11 min-w-10 shrink-0 select-none items-center justify-center rounded-md border px-2 text-xs font-medium active:bg-overlay`;
const PLAIN = `border-line bg-canvas text-content`;
const ARMED = `border-primary-500/60 bg-primary-500/16 text-accent`;
</script>

<template>
    <div class="flex shrink-0 items-center border-t border-line bg-card" @mousedown.prevent @contextmenu.prevent @focusin="giveBack">
        <div class="scrollbar-none flex min-w-0 flex-1 touch-pan-x items-center gap-1 overflow-x-auto overscroll-x-contain px-1.5 py-1">
            <button type="button" :class="[KEY, armed.on.ctrl ? ARMED : PLAIN]" :aria-pressed="armed.on.ctrl" @click="armed.toggle(`ctrl`)">
                {{ modifierName(`ctrl`) }}
            </button>
            <button
                v-for="key in LINE"
                :key="key.code"
                type="button"
                :class="[KEY, PLAIN]"
                :aria-label="key.name"
                @pointerdown="hold(key)"
                @pointercancel="release"
                @pointerleave="release"
                @click="press(key)"
            >
                {{ key.label }}
            </button>
            <button type="button" :class="[KEY, PLAIN]" @click="pasteNow">{{ t(`browsers.keys.paste`) }}</button>
            <button
                v-for="modifier in [`alt`, `shift`] as const"
                :key="modifier"
                type="button"
                :class="[KEY, armed.on[modifier] ? ARMED : PLAIN]"
                :aria-pressed="armed.on[modifier]"
                @click="armed.toggle(modifier)"
            >
                {{ modifierName(modifier) }}
            </button>
            <button
                v-for="key in FAR"
                :key="key.code"
                type="button"
                :class="[KEY, PLAIN]"
                @pointerdown="hold(key)"
                @pointercancel="release"
                @pointerleave="release"
                @click="press(key)"
            >
                {{ key.label }}
            </button>
        </div>
        <button
            type="button"
            class="flex h-11 w-12 shrink-0 items-center justify-center border-l border-line text-muted active:bg-overlay"
            :aria-label="t(`browsers.keys.hide`)"
            @click="field.shutKeyboard()"
        >
            <Icon name="chevron-down" />
        </button>
    </div>
</template>
