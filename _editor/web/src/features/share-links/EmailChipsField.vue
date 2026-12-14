<!-- Addresses as chips in one field: typed or pasted, each becomes a chip on a comma, a space, Enter or leaving the field;
     Backspace in the empty field takes the last one back to edit. An address the contract would refuse is inked as one. -->
<script setup lang="ts">
import { Icon, toneWash } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref, useId } from "vue";
import { addEmails, isEmail } from "../../models/share-links/shareLinkDraft";

const t = useT();

const { label, invalid = false } = defineProps<{ label: string; invalid?: boolean }>();
const emails = defineModel<readonly string[]>({ required: true });

const typed = ref(``);
const field = ref<HTMLInputElement>();
const id = useId();

const commit = (): void => {
    if (typed.value.trim() !== ``) {
        emails.value = addEmails(emails.value, typed.value);
    }
    typed.value = ``;
};

const SEPARATORS = new Set([`,`, `;`, ` `]);
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Enter` || SEPARATORS.has(event.key)) {
        // Enter here makes a chip; it must not submit the dialog's form with the address half-typed.
        event.preventDefault();
        commit();
        return;
    }
    if (event.key === `Backspace` && typed.value === `` && emails.value.length > 0) {
        event.preventDefault();
        typed.value = emails.value.at(-1) ?? ``;
        emails.value = emails.value.slice(0, -1);
    }
};

const onPaste = (event: ClipboardEvent): void => {
    const text = event.clipboardData?.getData(`text`) ?? ``;
    if (/[\s,;]/u.test(text.trim())) {
        event.preventDefault();
        emails.value = addEmails(emails.value, `${typed.value} ${text}`);
        typed.value = ``;
    }
};

const remove = (email: string): void => {
    emails.value = emails.value.filter((kept) => kept !== email);
    field.value?.focus();
};
</script>

<template>
    <div class="ui-field">
        <label :for="id" class="ui-field-label">{{ label }}</label>
        <!-- The shell is the frame and takes the focus, so the chips read as the field's contents; a press anywhere in it puts
             the caret after them. -->
        <div
            class="ui-field-shell flex min-h-9 cursor-text flex-wrap items-center gap-1 px-2 py-1"
            :class="invalid ? `ui-field-error-box` : ``"
            @click="field?.focus()"
        >
            <span
                v-for="email in emails"
                :key="email"
                class="inline-flex max-w-full items-center gap-1 rounded-md py-0.5 pr-0.5 pl-2 text-xs"
                :class="isEmail(email) ? `bg-overlay text-content` : toneWash(`danger`)"
            >
                <span class="truncate">{{ email }}</span>
                <button
                    type="button"
                    class="touch-target flex size-4 shrink-0 items-center justify-center rounded text-subtle hover:bg-overlay hover:text-content"
                    :aria-label="t(`shareLinks.emailChips.remove`, { email })"
                    @click.stop="remove(email)"
                >
                    <Icon name="times" class="text-3xs" />
                </button>
            </span>
            <input
                :id="id"
                ref="field"
                v-model="typed"
                type="email"
                inputmode="email"
                autocomplete="off"
                spellcheck="false"
                class="field-bare min-w-32 flex-1"
                :aria-invalid="invalid || undefined"
                :placeholder="emails.length === 0 ? t(`shareLinks.emailChips.placeholder`) : undefined"
                @keydown="onKey"
                @paste="onPaste"
                @blur="commit"
            />
        </div>
    </div>
</template>
