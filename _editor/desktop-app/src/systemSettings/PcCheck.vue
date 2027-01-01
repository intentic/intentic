<script setup lang="ts">
import { PcQuestionSchema, PcReportSchema, type PcQuestion, type PcReport } from "@intentic/api-contract/pc-compat";
import { Button, Code, DisclosureRow, formatDateTime, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { computed, ref } from "vue";
import { z } from "zod";

const device = z.object({ bus: z.string(), id: z.string(), driver: z.string() });
const inventory = z.object({
    maker: z.string(),
    model: z.string(),
    version: z.string(),
    questions: z.array(PcQuestionSchema),
    told: z.object({
        graphics: z.array(device),
        network: z.array(device),
        devices: z.array(device),
        sound: z.enum(["capture", "playback", "both", "none"]),
        tpm: z.boolean(),
        secureBoot: z.enum(["on", "off", "absent"]),
        sleepCan: z.boolean(),
        lastSleep: z.number(),
        lastWake: z.number(),
        sleepFailed: z.number(),
        crashes: z.number(),
    }),
    share: z.string().nullable(),
});
const t = useT();
const check = ref<z.infer<typeof inventory>>();
const answers = ref<PcReport["answers"]>({});
const question = computed(() => check.value?.questions.find((key) => answers.value[key] === undefined));
const busy = ref(false);
const error = ref(false);
const detail = ref<string | null>();
const preview = ref<string>();
const sent = ref(false);
const devices = ref(false);
const facts = computed(() => {
    if (!check.value) {
        return [];
    }
    const { told } = check.value;
    const none = t(`desktop.os.pc.none`);
    const date = (seconds: number) => (seconds ? formatDateTime(seconds * 1000) : none);
    const cards = (list: typeof told.graphics) => list.map((d) => d.driver || d.id).join(", ") || none;
    return [
        [t(`desktop.os.pc.graphics`), cards(told.graphics)],
        [t(`desktop.os.pc.sound`), t(`desktop.os.pc.${told.sound}`)],
        [t(`desktop.os.pc.network`), cards(told.network)],
        [t(`desktop.os.pc.tpm`), told.tpm ? t(`desktop.os.pc.present`) : none],
        [t(`desktop.os.pc.boot`), t(`desktop.os.pc.${told.secureBoot}`)],
        [t(`desktop.os.pc.crashes`), told.crashes],
        [t(`desktop.os.pc.sleep`), told.sleepCan ? date(told.lastSleep) : t(`desktop.os.pc.absent`)],
        [t(`desktop.os.pc.wake`), date(told.lastWake)],
        [t(`desktop.os.pc.failures`), told.sleepFailed],
    ];
});

const once = async (job: () => Promise<void>) => {
    if (busy.value) {
        return;
    }
    busy.value = true;
    error.value = false;
    try {
        await job();
    } catch {
        error.value = true;
    } finally {
        busy.value = false;
    }
};
const close = () => {
    check.value = undefined;
    answers.value = {};
    preview.value = undefined;
    detail.value = undefined;
    error.value = devices.value = sent.value = false;
};
const start = () =>
    once(async () => {
        close();
        check.value = inventory.parse(await invoke("os_pc_check", { check: {} }));
    });
const probe = (key: PcQuestion) =>
    once(async () => {
        detail.value = undefined;
        const result = await invoke("os_pc_check", { check: { probe: key } });
        detail.value = z.object({ detail: z.string().nullable() }).parse(result).detail;
    });
const answer = (value: "yes" | "no" | "skip") => {
    if (busy.value || !question.value) {
        return;
    }
    answers.value[question.value] = value;
    detail.value = undefined;
    error.value = false;
};
const review = () =>
    once(async () => {
        const report = inventory.parse(await invoke("os_pc_check", { check: { answers: answers.value } })).share;
        if (!report) {
            throw new Error("Missing PC report");
        }
        PcReportSchema.parse(JSON.parse(report));
        preview.value = report;
    });
const share = () =>
    once(async () => {
        if (!preview.value || sent.value) {
            return;
        }
        await invoke("os_pc_share", { answers: answers.value, preview: preview.value });
        sent.value = true;
    });
</script>

<template>
    <RowGroup>
        <Row
            icon="desktop"
            :title="t(`desktop.os.pc.title`)"
            :description="check ? [check.maker, check.model, check.version].filter(Boolean).join(' · ') : t(`desktop.os.pc.local`)"
        >
            <template #control>
                <Button v-if="!check" size="small" tier="boring" :loading="busy" :label="t(`desktop.os.pc.start`)" @click="start" />
                <Button v-else size="small" tier="quiet" :disabled="busy" :label="t(`ui.action.close`)" @click="close" />
            </template>
            <template v-if="check" #below>
                <dl class="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                    <div v-for="[label, value] in facts" :key="label" class="min-w-0">
                        <dt class="text-muted">{{ label }}</dt>
                        <dd class="mt-0.5 break-words text-content">{{ value }}</dd>
                    </div>
                </dl>
            </template>
        </Row>
        <template v-if="check">
            <DisclosureRow
                v-model:open="devices"
                :title="t(`desktop.os.pc.devices`)"
                :description="
                    t(`desktop.os.pc.bindings`, { count: check.told.devices.filter((d) => !!d.driver).length, total: check.told.devices.length })
                "
            >
                <template #below>
                    <div v-for="(d, index) in check.told.devices" :key="index" class="flex flex-wrap justify-between gap-x-3 py-1 font-mono text-xs">
                        <span class="text-muted">{{ d.bus.toUpperCase() }} {{ d.id }}</span>
                        <span class="break-all">{{ d.driver || t(`desktop.os.pc.unbound`) }}</span>
                    </div>
                </template>
            </DisclosureRow>
            <Row
                v-if="question"
                :title="t(`desktop.os.pc.test.${question}`)"
                :description="t(`desktop.os.pc.step`, { step: Object.keys(answers).length + 1, total: check.questions.length })"
            >
                <template #below>
                    <div class="mt-2 flex flex-col gap-2 text-sm" aria-live="polite">
                        <template v-if="detail != null">
                            <pre v-if="question === 'camera'" class="overflow-x-auto font-mono text-2xs leading-none">{{ detail }}</pre>
                            <span v-else-if="detail" class="text-muted">{{ detail }}</span>
                            <p>{{ t(`desktop.os.pc.ask.${question}`) }}</p>
                        </template>
                        <span v-else-if="detail === null">{{ t(`desktop.os.pc.unavailable`) }}</span>
                        <span v-else-if="question !== 'wake'" class="text-muted">{{ t(`desktop.os.pc.do.${question}`) }}</span>
                        <p v-else>{{ t(`desktop.os.pc.ask.wake`) }}</p>
                        <div class="flex flex-wrap items-center gap-2">
                            <template v-if="detail != null || question === 'wake'">
                                <Button size="small" tier="boring" :label="t(`desktop.os.pc.yes`)" @click="answer('yes')" />
                                <Button size="small" tier="quiet" :label="t(`ui.action.no`)" @click="answer('no')" />
                            </template>
                            <Button v-else size="small" tier="boring" :loading="busy" :label="t(`desktop.os.pc.run`)" @click="probe(question)" />
                            <Button size="small" tier="quiet" :disabled="busy" :label="t(`ui.action.skip`)" @click="answer('skip')" />
                        </div>
                    </div>
                </template>
            </Row>
            <RowNote v-else-if="sent" tone="success">{{ t(`desktop.os.pc.sent`) }}</RowNote>
            <RowNote v-else-if="!check.share">{{ t(`desktop.os.pc.noShare`) }}</RowNote>
            <template v-else-if="!preview">
                <Row :title="t(`desktop.os.pc.done`)">
                    <template #control>
                        <Button size="small" tier="boring" :loading="busy" :label="t(`desktop.os.pc.review`)" @click="review" />
                    </template>
                </Row>
                <RowNote>{{ t(`desktop.os.pc.local`) }}</RowNote>
            </template>
            <Row v-else :title="t(`desktop.os.pc.report`)">
                <template #below>
                    <div class="mt-2 flex min-w-0 flex-col gap-3">
                        <Code lang="json" :code="preview" :copyable="false" :wrap="true" :scroll-lines="14" />
                        <p class="text-sm text-muted">{{ t(`desktop.os.pc.public`) }}</p>
                        <div class="flex flex-wrap justify-end gap-2">
                            <Button size="small" tier="quiet" :disabled="busy" :label="t(`ui.action.cancel`)" @click="close" />
                            <Button size="small" tier="accent" :loading="busy" :label="t(`desktop.os.pc.share`)" @click="share" />
                        </div>
                    </div>
                </template>
            </Row>
        </template>
        <RowNote v-if="error" tone="warning">{{ t(`desktop.os.pc.error`) }}</RowNote>
    </RowGroup>
</template>
