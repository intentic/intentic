<script setup lang="ts">
import { Button } from "@intentic/ui";
import { ref } from "vue";
import { useT } from "@intentic/ui/i18n";
import { usePaneModelPick } from "../../../models/conversations/accounts/paneModelPick";

// The model list reached from a notice rather than from the composer's own pill (the account gate, a turn a refusal stopped):
// opens the shell's picker anchored to itself, and applies the answer to this pane's conversation, same as a pick
// from the composer would. Anchored to itself, not the pill, so the panel opens where the press happened.

const t = useT();

// A notice may name the press for its own moment ("Choose another" on the account gate) and make it the
// card's filled press, or one of its alternatives beside that press (`boring`); the account gate keeps the plain
// "Choose a model". `stopsTurn`: the turn still running here cannot succeed (its provider is gone), so a pick onto
// another provider stops it rather than waiting for it to fail (paneModelPick.ts).
const props = defineProps<{ label?: string; tier?: `accent` | `boring`; stopsTurn?: boolean }>();

// The props themselves, read at the press, so a door that changes its mind between renders is read as it stands.
const pick = usePaneModelPick(props);

// Button is a component; the ref is its instance, `$el` is the actual <button> element used as anchor.
const listButton = ref<{ $el?: unknown }>();
const chooseModel = async (): Promise<void> => {
    const anchor = listButton.value?.$el;
    if (anchor instanceof HTMLElement) {
        await pick(anchor);
    }
};
</script>

<template>
    <Button ref="listButton" size="small" thumb class="shrink-0" :tier="props.tier" @click="chooseModel">
        <Icon name="th-large" />{{ props.label ?? t(`chat.chatChooseModelButton.chooseModel`) }}
    </Button>
</template>
