<!-- The way in to a sandbox's own editor while Intentic is down (copy.html): one code, typed. Wears the entry material, as /login does. -->
<script setup lang="ts">
import { AppBrand, Button, Code, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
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

const said = computed(() => {
    switch (refusal.value) {
        case undefined: {
            return undefined;
        }
        case `refused`: {
            return t(`desktop.copySignIn.refused`);
        }
        case `throttled`: {
            return t(`desktop.copySignIn.throttled`);
        }
        case `failed`: {
            return t(`desktop.copySignIn.failed`);
        }
    }
});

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
    <div class="entry door">
        <div class="entry-plate" aria-hidden="true"><div class="entry-plate-img"></div></div>

        <main class="shell">
            <header class="mark"><AppBrand /></header>

            <h1 class="headline">
                <span class="beat"
                    ><span class="entry-display">{{ t(`desktop.copySignIn.offline`) }}</span
                    ><span class="entry-stop">.</span></span
                >
                <span class="beat"
                    ><span class="entry-display">{{ t(`desktop.copySignIn.sandboxIsnt`) }}</span
                    ><span class="entry-stop">.</span></span
                >
            </h1>

            <section class="entry-frame gate">
                <span class="entry-corner entry-corner-tl"></span>
                <span class="entry-corner entry-corner-tr"></span>
                <span class="entry-corner entry-corner-bl"></span>
                <span class="entry-corner entry-corner-br"></span>
                <span class="entry-finial" aria-hidden="true"><AppBrand shape="mark" /></span>

                <p class="say">{{ t(`desktop.copySignIn.runThere`) }}</p>
                <Code :code="COMMAND" lang="bash" />

                <form class="form" @submit.prevent="submit">
                    <label :for="fieldId" class="say">{{ t(`desktop.copySignIn.typeCode`) }}</label>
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
                    <Notice v-if="said" tone="warning" class="rounded-none">{{ said }}</Notice>
                </div>

                <a class="escape" :href="appUrl">{{ t(`desktop.copySignIn.useThisBrowser`) }}</a>
            </section>
        </main>
    </div>
</template>

<style scoped>
/* Layout only, on /login's measures; the plate, the frame and the buttons are shared material in @intentic/entry-css. */
.door {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: clamp(1rem, 2.5vw, 2rem) 1.5rem;
}
.shell {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    max-width: 46rem;
    margin: auto;
    text-align: center;
}
.mark {
    font-size: 1.375rem;
    margin-bottom: clamp(1rem, 3vh, 1.75rem);
}
.headline {
    margin: 0;
    font-family: var(--face-display);
    font-size: clamp(1.75rem, min(7.2vw, 6.4vh), 3.4rem);
    line-height: 1.24;
    font-weight: var(--font-weight-semibold);
}
.beat {
    display: block;
    text-wrap: balance;
}
.gate {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    width: 100%;
    max-width: 27rem;
    margin-top: clamp(2rem, 5vh, 3rem);
    padding: 2rem 2rem 1.25rem;
    text-align: left;
}
.form {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    margin-top: 0.9rem;
}
.say {
    font-size: 0.875rem;
    color: var(--ink-muted);
}
.escape {
    margin-top: 0.25rem;
    font-size: 0.75rem;
    text-align: center;
    color: var(--ink-subtle);
    transition: color var(--motion-hover);
}
.escape:hover {
    color: var(--ink);
}
@media (max-width: 40rem) {
    .door {
        padding-left: 1rem;
        padding-right: 1rem;
    }
    .gate {
        padding-left: 1.25rem;
        padding-right: 1.25rem;
    }
}
</style>
