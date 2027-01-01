<!-- THE SHEET OVER A PAGE THAT IS TO BE PRINTED, on Intentic OS (the app's browser/printing.rs): what comes out on the left, as
     the PDF that is sent has it, and where to and how on the right. What the printer cannot do is not asked. Enter prints, and
     Escape does not. A printer that waits for paper takes it all the same, and says so here. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import type { IntenticOsPrinter, IntenticOsPrintOptions } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { Button, Icon, Picker, SegmentedControl, ToggleSwitch, toneFill, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import type { LocalPrinting, LocalPrints, LocalPrintSheet } from "../../../app/environments/localHost";
import { commitCount } from "../../../features/sandbox/agent-settings/models/numberInputs";
import { allPages, AS_PDF, isSameSheet, MOST_COPIES, optionsOf, pagesIn, sheetsOf, troubleOf } from "./printAnswers";
import { type PrintsKept, usePrintMemory } from "./printMemory";
import PrintPreview from "./PrintPreview.vue";

const { prints, printing, printers, trouble, print, save, leave } = defineProps<{
    prints: Pick<LocalPrints, `lay` | `pages` | `settings`>;
    printing: LocalPrinting;
    /** The preferred one first. */
    printers: readonly IntenticOsPrinter[];
    /** Why they cannot be told, where they cannot. */
    trouble: string | undefined;
    /* What answers it. Given and not said, since the sheet may be gone before they are through; refused, it is still here. */
    print: (id: number, options: IntenticOsPrintOptions, printer: string) => Promise<void>;
    save: (id: number) => Promise<void>;
    leave: (id: number) => Promise<void>;
}>();

const t = useT();
const id = useId();
const memory = usePrintMemory();

/* WHERE TO. One that is added while this is up is where it goes, where nobody said otherwise. */
const picked = ref<string>();
const to = computed({
    get: () => (picked.value === AS_PDF ? AS_PDF : ((printers.find((one) => one.id === picked.value) ?? printers[0])?.id ?? AS_PDF)),
    set: (next) => (picked.value = next),
});
const printer = computed(() => printers.find((one) => one.id === to.value));
const places = computed(() => [
    ...(printers.length === 0 ? [] : [{ options: printers.map(({ id: value, name }) => ({ value, label: name, icon: `print` as const })) }]),
    { options: [{ value: AS_PDF, label: t(`local.browser.print.pdf`), icon: `file-pdf` as const }] },
]);
const troubled = computed(() => printer.value && troubleOf(t, printer.value));

/* HOW. */
const copies = ref(1);
const which = ref<`all` | `some`>(`all`);
const typed = ref(``);
// As this printer printed last, but for what is said now, which goes to whichever printer it is sent to.
const said = ref<PrintsKept>({});
const last = computed(() => ({ ...memory.of(to.value), ...said.value }));
const sayAlso = (more: PrintsKept): void => void (said.value = { ...said.value, ...more });
const color = computed({
    get: () => (last.value.color === false ? `off` : `on`),
    set: (next: `on` | `off`) => sayAlso({ color: next === `on` }),
});
const isBoth = computed(() => printer.value?.twoSided === true && last.value.both === true);
const papers = computed(() => printer.value?.papers ?? []);
const paper = computed(() => papers.value.find((one) => one.id === last.value.paper) ?? papers.value[0]);
const isGray = computed(() => printer.value !== undefined && (!printer.value.color || color.value === `off`));

/* ITS PAGES. The first are laid out as the page itself says, and the rest as is said here. */
const read = shallowRef<{ readonly count: number; readonly isWide: boolean }>();
const turned = ref<`upright` | `across`>();
const ground = ref(printing.sheet?.ground ?? false);
const isLocked = ref(false);
// What keeps a printer from it: there are no pages, or they are read by nobody.
const refusal = computed(() =>
    printing.failed
        ? t(`local.browser.print.noPages`)
        : isLocked.value && printer.value !== undefined
          ? t(`local.browser.print.failed.password`)
          : undefined,
);
const layout = computed({
    get: () => turned.value ?? (read.value?.isWide === true ? `across` : `upright`),
    set: (next) => (turned.value = next),
});
const asked = shallowRef<LocalPrintSheet>();
const asking = ref(0);
const isLaying = computed(() => printing.laying || asking.value > 0);
// The page has gone on to another since, and what there is of it is all there will be.
const isStuck = ref(false);
const canLay = computed(() => printing.sheet !== undefined && !isStuck.value);
const wanted = computed<LocalPrintSheet | undefined>(() => {
    if (printing.sheet === undefined || (read.value === undefined && turned.value === undefined)) {
        return undefined;
    }
    const { width, height } = paper.value ?? printing.sheet;
    return { width, height, across: layout.value === `across`, ground: ground.value };
});
watch(
    wanted,
    async (now) => {
        const is = asked.value ?? (printing.sheet && { ...printing.sheet, across: read.value?.isWide === true });
        if (now === undefined || is === undefined || isStuck.value || isSameSheet(now, is)) {
            return;
        }
        asked.value = now;
        asking.value += 1;
        try {
            await prints.lay(printing.id, now);
        } catch (error) {
            wrong.value = errorMessage(error);
        } finally {
            asking.value -= 1;
        }
    },
    { immediate: true },
);
watch(isLaying, (laying) => {
    if (!laying && asked.value !== undefined && printing.sheet !== undefined && !isSameSheet(asked.value, printing.sheet)) {
        isStuck.value = true;
        turned.value = undefined;
    }
});
// Until they are there: as the paper lies.
const blank = computed(() => {
    const { width, height } = wanted.value ?? printing.sheet ?? { width: 210, height: 297 };
    return layout.value === `across` ? { width: height, height: width } : { width, height };
});

const pages = computed(() =>
    which.value === `all` || printer.value === undefined ? allPages(read.value?.count ?? 0) : pagesIn(typed.value, read.value?.count ?? Infinity),
);
const isMistyped = computed(() => pages.value === undefined && typed.value.trim() !== ``);
const sheets = computed(() => sheetsOf(pages.value?.pages.size ?? 0, copies.value, isBoth.value));

/* AWAY WITH IT. */
const wrong = ref<string>();
const field = useTemplateRef<HTMLInputElement>(`field`);
/** Once its last pages are there. */
const isLaid = (): Promise<void> =>
    new Promise((done) => {
        watch(
            isLaying,
            (laying, _was, stop) => {
                if (!laying) {
                    stop(() => {});
                    done();
                }
            },
            { immediate: true },
        );
    });
const isSending = ref(false);
const send = async (): Promise<void> => {
    if (isSending.value) {
        return;
    }
    if (pages.value === undefined) {
        field.value?.focus();
        return;
    }
    wrong.value = undefined;
    isSending.value = true;
    try {
        await isLaid();
        if (refusal.value !== undefined) {
            return;
        }
        if (printer.value === undefined) {
            await save(printing.id);
            return;
        }
        const { id: at, name } = printer.value;
        const options = optionsOf({
            printer: printer.value,
            copies: copies.value,
            pages: pages.value,
            isColor: color.value === `on`,
            isBoth: isBoth.value,
            paper: paper.value,
            isWide: read.value?.isWide === true,
        });
        const kept = last.value;
        await print(printing.id, options, name);
        memory.keep(at, kept);
    } catch (error) {
        wrong.value = errorMessage(error);
    } finally {
        isSending.value = false;
    }
};
const cancel = async (): Promise<void> => {
    try {
        await leave(printing.id);
    } catch (error) {
        wrong.value = errorMessage(error);
    }
};
const step = (by: number): void => void (copies.value = Math.min(MOST_COPIES, Math.max(1, copies.value + by)));

const go = useTemplateRef<HTMLElement>(`go`);
const dialog = useTemplateRef<HTMLElement>(`dialog`);
// A button that is held lets the keyboard go, and Escape and Enter are the sheet's all the while.
const holdKeys = (): void => {
    const has = document.activeElement;
    if (has === null || has.matches(`:disabled`) || dialog.value?.contains(has) !== true) {
        dialog.value?.focus();
    }
};
onMounted(() => {
    go.value?.querySelector(`button`)?.focus();
    holdKeys();
});
watch([isSending, refusal], holdKeys, { flush: `post` });
const mistake = useTemplateRef<HTMLElement>(`mistake`);
watch(mistake, (here) => here?.scrollIntoView({ block: `nearest` }));
// What is asked for in the middle of the list is written where it is asked.
watch(which, async (now) => {
    if (now === `some`) {
        await nextTick();
        field.value?.focus();
    }
});
</script>

<template>
    <div data-over-page class="ui-scrim @container absolute inset-0 z-40 flex items-center justify-center p-4" @mousedown.self.prevent>
        <form
            ref="dialog"
            role="dialog"
            :aria-labelledby="`${id}-title`"
            tabindex="-1"
            class="ui-dialog-surface flex h-[38rem] max-h-full w-[26rem] max-w-full overflow-hidden outline-none @3xl:w-[54rem]"
            data-print-sheet
            @submit.prevent
            @keydown.esc.prevent.stop="cancel"
            @keydown.enter.self.prevent="send"
        >
            <PrintPreview
                class="hidden min-w-0 flex-1 @3xl:block"
                :turn="printing.turn"
                :load="() => prints.pages(printing.id)"
                :blank="printing.failed || isLocked ? undefined : blank"
                :gray="isGray"
                :chosen="pages?.pages"
                @read="(now) => (read = now)"
                @locked="isLocked = true"
            />
            <div class="flex min-h-0 w-full shrink-0 flex-col @3xl:w-96">
                <header class="shrink-0 px-5 pt-5 pb-4">
                    <h2 :id="`${id}-title`" class="text-base font-semibold text-content">{{ t(`local.browser.print.title`) }}</h2>
                    <p v-if="printing.title" class="truncate text-xs text-muted" v-tooltip.bottom.overflow="printing.title">{{ printing.title }}</p>
                </header>

                <div
                    class="grid min-h-0 flex-1 auto-rows-min grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-4 gap-y-3.5 overflow-y-auto px-5 pb-4 text-xs"
                >
                    <span class="text-muted">{{ t(`local.browser.print.to`) }}</span>
                    <Picker v-model="to" :options="places" :aria-label="t(`local.browser.print.to`)" class="w-full text-sm" />
                    <div
                        v-if="troubled"
                        class="col-start-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-md px-2.5 py-1.5"
                        :class="toneFill(troubled.waits ? `warning` : `neutral`, `strong`)"
                        role="status"
                    >
                        <span>{{ troubled.says }}</span>
                        <Button
                            v-if="troubled.signIn"
                            size="small"
                            tier="boring"
                            :label="t(`local.browser.print.signIn`)"
                            @click="prints.settings()"
                        />
                    </div>
                    <div v-if="printers.length === 0" class="col-start-2 flex flex-col items-start gap-2 text-muted">
                        <span>{{ trouble ?? t(`local.browser.print.noPrinter`) }}</span>
                        <Button size="small" tier="boring" :label="t(`local.browser.print.addPrinter`)" @click="prints.settings()" />
                    </div>

                    <template v-if="printer">
                        <span class="text-muted">{{ t(`local.browser.print.copies`) }}</span>
                        <span class="flex items-center gap-1">
                            <button
                                type="button"
                                :class="ui.iconButton({ size: `md` })"
                                :disabled="copies === 1"
                                :aria-label="t(`local.browser.print.fewer`)"
                                @click="step(-1)"
                            >
                                <Icon name="minus" class="text-2xs" />
                            </button>
                            <input
                                type="number"
                                inputmode="numeric"
                                min="1"
                                :max="MOST_COPIES"
                                :value="copies"
                                :aria-label="t(`local.browser.print.copies`)"
                                :class="ui.input({ size: `sm` }, `w-14 [appearance:textfield] text-center tabular-nums`)"
                                @change="(event) => commitCount(event, copies, { min: 1, max: MOST_COPIES }, (next) => (copies = next))"
                                @keydown.enter.prevent="
                                    (event) => {
                                        commitCount(event, copies, { min: 1, max: MOST_COPIES }, (next) => (copies = next));
                                        send();
                                    }
                                "
                            />
                            <button
                                type="button"
                                :class="ui.iconButton({ size: `md` })"
                                :disabled="copies === MOST_COPIES"
                                :aria-label="t(`local.browser.print.more`)"
                                @click="step(1)"
                            >
                                <Icon name="plus" class="text-2xs" />
                            </button>
                        </span>

                        <span class="text-muted">{{ t(`local.browser.print.pages`) }}</span>
                        <span class="flex items-center gap-2">
                            <SegmentedControl
                                v-model="which"
                                class="shrink-0"
                                :aria-label="t(`local.browser.print.pages`)"
                                :options="[
                                    { value: `all`, label: t(`local.browser.print.all`) },
                                    { value: `some`, label: t(`local.browser.print.some`) },
                                ]"
                            />
                            <input
                                v-if="which === `some`"
                                ref="field"
                                v-model="typed"
                                autocomplete="off"
                                spellcheck="false"
                                placeholder="1-3, 5"
                                :aria-label="t(`local.browser.print.which`)"
                                :aria-invalid="isMistyped"
                                :class="ui.input({ size: `sm` }, `min-w-0 flex-1 tabular-nums`)"
                                @keydown.enter.prevent="send"
                            />
                        </span>
                        <p v-if="isMistyped" ref="mistake" class="col-start-2 -mt-1.5 text-danger" role="alert">
                            {{ read ? t(`local.browser.print.mistyped`, { count: read.count }, read.count) : t(`local.browser.print.mistypedAny`) }}
                        </p>

                        <template v-if="printer.color">
                            <span class="text-muted">{{ t(`local.browser.print.color`) }}</span>
                            <SegmentedControl
                                v-model="color"
                                class="justify-self-start"
                                :aria-label="t(`local.browser.print.color`)"
                                :options="[
                                    { value: `on`, label: t(`local.browser.print.inColor`) },
                                    { value: `off`, label: t(`local.browser.print.gray`) },
                                ]"
                            />
                        </template>

                        <template v-if="printer.twoSided">
                            <span class="text-muted">{{ t(`local.browser.print.both`) }}</span>
                            <ToggleSwitch
                                :model-value="isBoth"
                                :aria-label="t(`local.browser.print.both`)"
                                @update:model-value="(on: boolean) => sayAlso({ both: on })"
                            />
                        </template>

                        <template v-if="papers.length > 1">
                            <span class="text-muted">{{ t(`local.browser.print.paper`) }}</span>
                            <Picker
                                :model-value="paper?.id"
                                :options="papers.map(({ id: value, name }) => ({ value, label: name }))"
                                :aria-label="t(`local.browser.print.paper`)"
                                class="w-full text-sm"
                                @update:model-value="(next) => sayAlso({ paper: next })"
                            />
                        </template>
                    </template>

                    <template v-if="canLay">
                        <span class="text-muted">{{ t(`local.browser.print.layout`) }}</span>
                        <SegmentedControl
                            v-model="layout"
                            class="justify-self-start"
                            :aria-label="t(`local.browser.print.layout`)"
                            :options="[
                                { value: `upright`, label: t(`local.browser.print.upright`) },
                                { value: `across`, label: t(`local.browser.print.across`) },
                            ]"
                        />
                        <span class="text-muted">{{ t(`local.browser.print.ground`) }}</span>
                        <ToggleSwitch v-model="ground" :aria-label="t(`local.browser.print.ground`)" />
                    </template>
                    <p v-if="isStuck" class="col-start-2 text-muted" role="status">{{ t(`local.browser.print.stuck`) }}</p>
                </div>

                <footer class="flex shrink-0 flex-col gap-3 border-t border-line px-5 py-4">
                    <p v-if="wrong ?? refusal" class="rounded-md px-2.5 py-1.5 text-xs" :class="toneFill(`danger`)" role="alert">
                        {{ wrong ?? refusal }}
                    </p>
                    <div class="flex items-center gap-2">
                        <span class="mr-auto text-xs text-muted tabular-nums">
                            {{
                                printer !== undefined && read !== undefined && sheets > 0
                                    ? t(`local.browser.print.sheets`, { count: sheets }, sheets)
                                    : ``
                            }}
                        </span>
                        <Button type="button" tier="quiet" :label="t(`ui.action.cancel`)" @click="cancel" />
                        <span ref="go" class="contents">
                            <Button
                                type="button"
                                tier="accent"
                                :disabled="refusal !== undefined"
                                :loading="isSending"
                                :label="printer === undefined ? t(`local.browser.print.save`) : t(`local.browser.print.print`)"
                                @click="send"
                            />
                        </span>
                    </div>
                </footer>
            </div>
        </form>
    </div>
</template>
