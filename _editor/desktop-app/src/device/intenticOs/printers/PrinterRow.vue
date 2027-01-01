<script setup lang="ts">
import type { IntenticOsPrinter } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { Button, ContextMenu, menuGroups, Meter, Row, StatusBadge } from "@intentic/ui";
import { formatPercent, formatWhen } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { isLow, standsOf } from "./printerCard";
import { askToSignIn, cancelPrint, preferPrinter, printTestPage, removePrinter, signingIn, signingInTo, signInTo, stopSigningIn } from "./printers";
import SignInForm from "./SignInForm.vue";

// ONE PRINTER ADDED HERE: its name and how it stands, its ink or toner where it says, and what waits to be printed on it,
// each with its Cancel, or could not be, with why and its Remove. What is done with a printer now and then is in its ⋯ menu;
// one that waits for a name and a password asks for them here.

const t = useT();
const { printer } = defineProps<{
    printer: IntenticOsPrinter;
    /** Beside others: the one a page goes to when nobody picks is marked. */
    among: boolean;
}>();

const asks = computed(() => printer.problems.includes(`sign-in`));
const signing = computed(() => (signingIn.value?.to === printer.id ? signingIn.value : undefined));
const signedIn = computed(() => printer.signIn !== null && printer.signIn.user !== null);
const signInLabel = computed(() => t(signedIn.value ? `desktop.os.signIn.change` : `desktop.os.signIn.menu`));

/** It prints nothing until a person has been to it. */
const stopped = computed(() => printer.state === `stopped`);

const menu = useTemplateRef<InstanceType<typeof ContextMenu>>(`menu`);
const items = computed(() =>
    menuGroups(
        [
            { label: t(`desktop.os.printers.testPage`), icon: `file`, command: () => void printTestPage(printer) },
            ...(printer.signIn === null ? [] : [{ label: signInLabel.value, icon: `key`, command: () => askToSignIn(printer.id) }]),
            ...(printer.preferred ? [] : [{ label: t(`desktop.os.printers.prefer`), icon: `check`, command: () => void preferPrinter(printer) }]),
        ],
        [{ label: t(`desktop.os.printers.remove`), icon: `trash`, danger: true, command: () => void removePrinter(printer) }],
    ),
);
const openMenu = (event: MouseEvent): void => menu.value?.show(event);
</script>

<template>
    <Row icon="print" :tone="stopped ? `warning` : `default`" indent :data-printer="printer.id">
        <template #title>
            <span class="flex min-w-0 items-baseline gap-2">
                <span class="min-w-0 truncate" v-tooltip.overflow="printer.name">{{ printer.name }}</span>
                <StatusBadge v-if="among && printer.preferred" size="xs" variant="neutral" icon="check" class="shrink-0" :label="t(`desktop.os.printers.preferred`)" />
            </span>
        </template>
        <template #description>
            <span class="line-clamp-2 md:line-clamp-1" :class="stopped && `text-warning`" v-tooltip.overflow="standsOf(printer)">{{ standsOf(printer) }}</span>
        </template>
        <template #meta>{{ t(`desktop.os.printers.${printer.connection}`) }}</template>
        <template #control>
            <Button v-if="asks && !signing" size="small" tier="boring" :label="t(`desktop.os.signIn.submit`)" @click="askToSignIn(printer.id)" />
            <Button size="small" tier="quiet" aria-haspopup="menu" :aria-label="t(`desktop.os.printers.moreOf`, { name: printer.name })" v-tooltip.top="t(`ui.action.moreActions`)" @click="openMenu">
                <template #icon><Icon name="ellipsis" /></template>
            </Button>
            <ContextMenu ref="menu" :model="items" :header="printer.name" />
        </template>

        <template v-if="signing || printer.supplies.length > 0 || printer.jobs.length > 0" #below>
            <div class="flex flex-col gap-3 pb-1">
                <SignInForm
                    v-if="signing"
                    :name="printer.name"
                    :said="asks"
                    :wrong="signing.wrong"
                    :busy="signingInTo === printer.id"
                    @login="(login) => signInTo(printer, login)"
                    @cancel="stopSigningIn"
                />
                <ul v-if="printer.supplies.length > 0" class="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-6 gap-y-2.5">
                    <li v-for="(supply, at) in printer.supplies" :key="at" class="flex min-w-0 flex-col gap-1.5 text-2xs text-muted">
                        <span class="flex min-w-0 items-center gap-2">
                            <!-- An ink as dark or as light as the card still has an edge. -->
                            <span
                                v-if="supply.color !== null"
                                class="size-2.5 shrink-0 rounded-full inset-ring inset-ring-content/25"
                                :style="{ backgroundColor: supply.color }"
                                aria-hidden="true"
                            />
                            <span class="min-w-0 flex-1 truncate" v-tooltip.overflow="supply.name">{{ supply.name }}</span>
                            <span class="shrink-0 tabular-nums" :class="isLow(supply) && `text-warning`">{{
                                supply.percent === null ? t(`desktop.os.printers.some`) : formatPercent(supply.percent, 0)
                            }}</span>
                        </span>
                        <Meter v-if="supply.percent !== null" :value="supply.percent / 100" :tone="isLow(supply) ? `warning` : `muted`" />
                    </li>
                </ul>
                <ul v-if="printer.jobs.length > 0" class="flex flex-col">
                    <li v-for="job in printer.jobs" :key="job.id" class="flex min-h-8 flex-wrap items-center justify-end gap-x-3 text-xs" :data-job="job.id">
                        <span class="min-w-0 flex-1 basis-32 truncate text-content" v-tooltip.overflow="job.name">{{ job.name }}</span>
                        <span class="shrink-0 text-2xs text-subtle tabular-nums">{{ job.printing ? t(`desktop.os.printers.printing`) : formatWhen(job.at) }}</span>
                        <Button
                            size="small"
                            tier="quiet"
                            :label="job.failed === null ? t(`ui.action.cancel`) : t(`desktop.os.printers.remove`)"
                            :aria-label="t(job.failed === null ? `desktop.os.printers.cancelOf` : `desktop.os.printers.removeOf`, { name: job.name })"
                            @click="() => cancelPrint(job)"
                        />
                        <p v-if="job.failed !== null" class="basis-full pb-1.5 text-2xs text-pretty text-warning">{{ t(`desktop.os.printers.failed.${job.failed}`) }}</p>
                    </li>
                </ul>
            </div>
        </template>
    </Row>
</template>
