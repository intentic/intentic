<!-- The way in to a sandbox's own editor while Intentic is down (copy.html): one code, typed. Wears /login's screen. -->
<script setup lang="ts">
import { Button, Card, Code, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { EntryHeadline, EntryScreen } from "@intentic/web/entry";
import { computed, nextTick, onMounted, ref, useId, useTemplateRef } from "vue";
import { caretAfter, CODE_LENGTH, codeOf, type CodeRefusal, type CopySignInProps, shownCode } from "./code";

const COMMAND = `ic sandbox code`;

const { signIn, appUrl } = defineProps<CopySignInProps>();

const t = useT();
const code = ref(``);
const checking = ref(false);
const refusal = ref<CodeRefusal>();
const field = useTemplateRef<HTMLInputElement>(`field`);
const fieldId = useId();

// Each is asked for as it is shown, so it follows the reader's language.
const SAID: Readonly<Record<CodeRefusal, () => string>> = {
    refused: () => t(`desktop.copySignIn.refused`),
    throttled: () => t(`desktop.copySignIn.throttled`),
    failed: () => t(`desktop.copySignIn.failed`),
};
const said = computed(() => (refusal.value === undefined ? undefined : SAID[refusal.value]()));

const submit = async (): Promise<void> => {
    if (checking.value || code.value.length !== CODE_LENGTH) {
        return;
    }
    checking.value = true;
    refusal.value = undefined;
    const answer = await signIn(code.value);
    if (answer === undefined) {
        return; // the page is loading again on the session: it stays busy until it goes
    }
    refusal.value = answer;
    checking.value = false;
    // A refused code is spent, so the next one starts on an empty field; one the sandbox never judged stays, to be sent again.
    if (answer === `refused`) {
        code.value = ``;
    }
    await nextTick();
    field.value?.focus();
};

// The tenth character submits it, as the last digit of an emailed code does (web's useEmailCode.ts).
const onInput = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
        return;
    }
    const caret = caretAfter(input.value.slice(0, input.selectionStart ?? undefined));
    const next = codeOf(input.value);
    const changed = next !== code.value;
    code.value = next;
    input.value = shownCode(next);
    input.setSelectionRange(caret, caret);
    if (changed && next.length === CODE_LENGTH) {
        void submit();
    }
};

onMounted(() => field.value?.focus());
</script>

<template>
    <EntryScreen>
        <EntryHeadline :beats="[t(`desktop.copySignIn.offline`), t(`desktop.copySignIn.sandboxIsnt`)]" />

        <Card class="mt-7 flex w-full flex-col gap-2.5 p-6 text-left">
            <p class="text-sm text-muted">{{ t(`desktop.copySignIn.runThere`) }}</p>
            <Code :code="COMMAND" lang="bash" />

            <form class="mt-3 flex flex-col gap-2.5" @submit.prevent="submit">
                <label :for="fieldId" class="text-sm text-muted">{{ t(`desktop.copySignIn.typeCode`) }}</label>
                <input
                    :id="fieldId"
                    ref="field"
                    :value="shownCode(code)"
                    type="text"
                    autocomplete="one-time-code"
                    autocapitalize="characters"
                    spellcheck="false"
                    :placeholder="shownCode(`X`.repeat(CODE_LENGTH))"
                    :disabled="checking"
                    :class="ui.input(`w-full text-center font-mono tracking-[0.3em]`)"
                    @input="onInput"
                />
                <Button
                    tier="accent"
                    type="submit"
                    :label="t(`ui.action.signIn`)"
                    class="w-full justify-center"
                    :loading="checking"
                    :disabled="code.length !== CODE_LENGTH"
                />
            </form>

            <!-- A live region from the first frame, so a refusal that appears in it is read out. -->
            <div role="status">
                <Notice v-if="said" tone="warning">{{ said }}</Notice>
            </div>

            <a :class="ui.textButton({ tone: `quiet`, size: `xs` }, `mx-auto`)" :href="appUrl">{{ t(`desktop.copySignIn.useThisBrowser`) }}</a>
        </Card>
    </EntryScreen>
</template>
