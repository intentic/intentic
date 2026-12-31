<script setup lang="ts">
import { Button, formatBytes, Icon, ui, useDevice } from "@intentic/extension-ui";
import { computed, nextTick, ref, watch } from "vue";
import { t } from "../i18n.js";
import { FILES_MAX } from "../limits";
import { VISITOR_TEXT_MAX } from "../wire";
import { type DrawnMessage, lineOf } from "./standing";
import { usePutFiles } from "./visitorFiles";

// WHERE A VISITOR IS ANSWERED: a contact's own composer (the editor's ChatComposer.vue), with the words, the files that go
// with them, the message they answer, and along the foot what holds for the chat (`foot`), with Send at its end. Words
// already sent are put right here too.

export interface Written {
    readonly text: string;
    readonly files: readonly string[];
    readonly answers: number | undefined;
    /** The message these are the new words of. */
    readonly edits: number | undefined;
}

const props = defineProps<{ chat: string; name: string; sending: boolean; /** Puts it to the visitor. Whether it went. */ send: (written: Written) => Promise<boolean> }>();
const emit = defineEmits<{ writes: [text: string] }>();

const { mobile } = useDevice();
const text = ref(``);
const field = ref<HTMLTextAreaElement>();
const picker = ref<HTMLInputElement>();
const { files, add, drop } = usePutFiles(() => props.chat);
const about = ref<{ readonly kind: `reply` | `edit`; readonly message: DrawnMessage }>();

const under = computed(() => files.value.some((file) => file.id === undefined && file.problem === undefined));
const whole = computed(() => files.value.flatMap((file) => file.id ?? []));
const isTooMany = computed(() => files.value.length > FILES_MAX);
const ready = computed(() => !props.sending && !under.value && !isTooMany.value && (text.value.trim() !== `` || (whole.value.length > 0 && about.value?.kind !== `edit`)));

const take = (next: typeof about.value): void => {
    if (next?.kind === `edit` || about.value?.kind === `edit`) {
        text.value = next?.kind === `edit` ? next.message.text : ``;
    }
    about.value = next;
    void nextTick(() => field.value?.focus({ preventScroll: true }));
};
const pick = (picked: Iterable<File>): void => {
    add(picked);
    field.value?.focus({ preventScroll: true });
};
defineExpose({ take, pick });

const submit = async (): Promise<void> => {
    if (!ready.value) {
        return;
    }
    const { kind, message } = about.value ?? {};
    const sent = files.value.map(({ key }) => key);
    if (await props.send({ text: text.value.trim(), files: kind === `edit` ? [] : whole.value, answers: kind === `reply` ? message?.seq : undefined, edits: kind === `edit` ? message?.seq : undefined })) {
        text.value = ``;
        about.value = undefined;
        if (kind !== `edit`) {
            drop(sent);
        }
    }
};

// As tall as its words up to its cap, from the moment it is drawn.
watch(
    [field, text],
    () => {
        if (field.value !== undefined) {
            field.value.style.height = `auto`;
            field.value.style.height = `${field.value.scrollHeight}px`;
        }
    },
    { flush: `post` },
);
watch(text, (words) => emit(`writes`, about.value?.kind === `edit` ? `` : words.trim()));

const onEnter = (event: KeyboardEvent): void => {
    if (!event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void submit();
    }
};
const onEscape = (event: KeyboardEvent): void => {
    if (about.value !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        take(undefined);
    }
};
const onPaste = (event: ClipboardEvent): void => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    if (pasted.length > 0 && event.clipboardData?.getData(`text/plain`) === ``) {
        event.preventDefault();
        pick(pasted);
    }
};
const onPicked = (): void => {
    pick([...(picker.value?.files ?? [])]);
    if (picker.value !== undefined) {
        picker.value.value = ``;
    }
};
</script>

<template>
    <form class="ui-field-shell composer-frame flex flex-col rounded-2xl border-line-strong bg-overlay shadow-sm" data-reply @submit.prevent="submit">
        <div v-if="about" class="flex items-center gap-2 pt-1.5 pr-1.5 pl-4" :data-about="about.kind">
            <span class="flex min-w-0 flex-1 items-baseline gap-1.5 text-2xs text-muted">
                <Icon :name="about.kind === `reply` ? `reply` : `pencil`" class="shrink-0 text-subtle" />
                <span class="shrink-0 font-medium">{{ about.kind === `reply` ? t(`visitors.act.reply`) : t(`visitors.act.edit`) }}</span>
                <span class="min-w-0 truncate text-subtle">{{ lineOf(about.message) }}</span>
            </span>
            <button type="button" :class="ui.iconButton({ size: `md` })" :aria-label="t(`visitors.act.drop`)" v-tooltip.top="t(`visitors.act.drop`)" data-about-close @click="take(undefined)"><Icon name="times" class="text-xs" /></button>
        </div>
        <ul v-if="files.length > 0" class="flex flex-wrap gap-1.5 px-3 pt-3" data-picked>
            <li
                v-for="file in files"
                :key="file.key"
                class="flex h-9 max-w-64 items-center gap-2 rounded-lg border bg-card pr-1 text-xs text-content"
                :class="[file.preview ? `pl-1` : `pl-2.5`, file.problem ? `border-danger` : `border-line-subtle`]"
                v-tooltip.top="file.problem"
                :data-picked-file="file.name"
            >
                <img v-if="file.preview" :src="file.preview" alt="" class="size-7 shrink-0 rounded-md object-cover" />
                <span class="flex min-w-0 flex-1 items-baseline gap-2">
                    <Icon v-if="file.problem" name="exclamation-triangle" class="shrink-0 text-danger" />
                    <Icon v-else-if="!file.id" name="spinner" spin class="shrink-0 text-info" />
                    <Icon v-else-if="!file.preview" name="file" class="shrink-0 text-muted" />
                    <span class="truncate">{{ file.name }}</span>
                    <span class="shrink-0 text-2xs text-subtle tabular-nums">{{ formatBytes(file.size) }}</span>
                </span>
                <button type="button" :class="ui.iconButton({ size: `xs` })" :aria-label="t(`visitors.files.remove`, { name: file.name })" @click="drop([file.key])"><Icon name="times" class="text-2xs" /></button>
            </li>
        </ul>
        <p v-if="isTooMany" class="px-4 pt-2 text-2xs text-danger">{{ t(`visitors.files.many`, { most: FILES_MAX }) }}</p>
        <textarea
            ref="field"
            v-model="text"
            rows="1"
            :maxlength="VISITOR_TEXT_MAX"
            :placeholder="t(`visitors.writeTo`, { name })"
            :aria-label="t(`visitors.writeTo`, { name })"
            class="field-bare block w-full resize-none px-4 pb-2 leading-relaxed md:text-xs"
            style="max-height: 45vh"
            :class="about ? `pt-1` : `pt-3`"
            @keydown.enter="onEnter"
            @keydown.esc="onEscape"
            @paste="onPaste"
        />
        <div class="flex items-center gap-2 px-2 pb-2 text-2xs">
            <button type="button" class="composer-ghost touch-target shrink-0" :class="mobile ? `size-11` : `size-8`" :aria-label="t(`visitors.files.attach`)" v-tooltip.top="t(`visitors.files.attach`)" data-attach @click="picker?.click()"><Icon name="paperclip" /></button>
            <input ref="picker" type="file" multiple hidden @change="onPicked" />
            <slot />
            <Button type="submit" tier="accent" class="composer-send ml-auto shrink-0 self-end" :disabled="!ready" :aria-label="t(`visitors.send`)" v-tooltip.top="t(`visitors.send`)" data-send>
                <Icon :name="sending ? `spinner` : `send`" :spin="sending" class="text-sm" />
            </Button>
        </div>
    </form>
</template>
