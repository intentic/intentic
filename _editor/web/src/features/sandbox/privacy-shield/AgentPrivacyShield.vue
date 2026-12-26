<script setup lang="ts">
import {
    PERSONAL_DATA_CLASSES,
    type PersonalDataClass,
    type PrivacyImages,
    type PrivacyNames,
    type PrivacyProvider,
    type PrivacyShieldMode,
    type PrivacyShieldPolicy,
} from "@intentic/sandbox-contract/schemas/privacy";
import { PRIVACY_LEAK_SOURCE_PREFIX } from "@intentic/sandbox-contract/schemas/privacy-leaks";
import { Await, Button, Checkbox, formatDate, formatDateTime, Notice, Row, RowGroup, RowNote, SegmentedControl, SkeletonRows } from "@intentic/ui";
import { formatFixed } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { ledgerTime, withClass } from "./privacyShield";
import PrivacyLeaks from "./PrivacyLeaks.vue";
import PrivacyNameDictionary from "./PrivacyNameDictionary.vue";
import PrivacyNeverMasked from "./PrivacyNeverMasked.vue";
import PrivacyRules from "./PrivacyRules.vue";
import PrivacyShieldRowOutline from "./PrivacyShieldRowOutline.vue";
import PrivacyTrustedProviders from "./PrivacyTrustedProviders.vue";
import PrivacyTryShield from "./PrivacyTryShield.vue";
import { shieldRefusal, usePrivacyShield, usePrivacySources } from "../../../models/sandbox/usePrivacyShield";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";
import HintLanes from "../../../components/hint/HintLanes.vue";

// The privacy shield: whether personal data is kept from model providers the owner does not trust, and what the
// gateway in front of them looks for. Off by default. What it did is Activity's (Personal data), with every other record of
// what agents did. The policy is changed by the owner, Full access, or someone given the Privacy shield, the only people
// the page opens to; a write anybody else sends comes back 403, and the refusal is said beside the control that sent it.
//
// SIMPLE IS OFF, WATCH OR ON (2026-12-19). The page's one switch (SandboxPrivacyShield.vue): Simple is that answer with
// what the shield has done so far; Advanced is everything it is told (the kinds, images, names, the lists, the trusted
// providers), drawn whether it runs or not so it can be set before it is turned on, then the leaks and the datasets
// while there is anything of them.

const t = useT();
const advanced = usePageAdvanced();

const { status, setPolicy, saveError, loaded } = usePrivacyShield();
const { sources: taught, forget, forgetError, loaded: listed } = usePrivacySources();
// A leak's own value is taught as a source of its own (`leak:<id>`), shown with its leak under Leaks, not as a dataset.
const sources = computed(() => taught.value.filter((source) => !source.source.startsWith(PRIVACY_LEAK_SOURCE_PREFIX)));

const policy = computed<PrivacyShieldPolicy | undefined>(() => status.value?.policy);
const ready = computed(() => policy.value !== undefined);
const mode = computed<PrivacyShieldMode>(() => policy.value?.mode ?? `off`);
const running = computed(() => mode.value !== `off`);
// A re-read that failed is said in place of the group's rows, as a first read that failed is.
const error = computed(() => (loaded.value.state === `ready` ? loaded.value.refreshError : undefined));
const sourcesError = computed(() => (listed.value.state === `ready` ? listed.value.refreshError : undefined));

// Off, watch, on, in escalating order, the same reading as the safety judge's switch above.
const MODES = computed(() => [
    { label: t(`sandbox.agentPrivacyShield.off`), value: `off` as const },
    { label: t(`sandbox.agentPrivacyShield.watch`), value: `watch` as const },
    { label: t(`sandbox.agentPrivacyShield.on`), value: `on` as const },
]);
const modeNote = computed(
    () =>
        ({
            off: t(`sandbox.agentPrivacyShield.offNote`),
            watch: t(`sandbox.agentPrivacyShield.watchNote`),
            on: t(`sandbox.agentPrivacyShield.onNote`),
        })[mode.value],
);

// An image always goes as an image: masked, with what the local reader finds painted over, or as it is.
const IMAGES = computed(() => [
    { label: t(`sandbox.agentPrivacyShield.mask`), value: `mask` as const },
    { label: t(`sandbox.agentPrivacyShield.allow`), value: `allow` as const },
]);
const images = computed<PrivacyImages>(() => policy.value?.images ?? `mask`);
const imagesNote = computed(
    () =>
        ({
            mask: t(`sandbox.agentPrivacyShield.maskNote`),
            allow: t(`sandbox.agentPrivacyShield.allowNote`),
        })[images.value],
);
// Masking without the reader installed holds every image back, since none can be checked; said, or "Mask" claims what
// the daemon cannot do yet.
const ocrMissing = computed(() => images.value === `mask` && status.value?.readers.ocr === false);

const NAMES = computed(() => [
    { label: t(`sandbox.agentPrivacyShield.dictionary`), value: `dictionary` as const },
    { label: t(`sandbox.agentPrivacyShield.model`), value: `model` as const },
]);
const names = computed<PrivacyNames>(() => policy.value?.names ?? `dictionary`);
const namesNote = computed(() =>
    names.value === `model` ? t(`sandbox.agentPrivacyShield.modelNote`) : t(`sandbox.agentPrivacyShield.dictionaryNote`),
);
const nameModelMissing = computed(() => names.value === `model` && status.value?.readers.model === false);

// Each kind's full name, for its checkbox.
const KINDS = computed(
    () =>
        ({
            "person-name": t(`sandbox.agentPrivacyShield.classes.personName`),
            "national-id": t(`sandbox.agentPrivacyShield.classes.nationalId`),
            "tax-id": t(`sandbox.agentPrivacyShield.classes.taxId`),
            "identity-document": t(`sandbox.agentPrivacyShield.classes.identityDocument`),
            "bank-account": t(`sandbox.agentPrivacyShield.classes.bankAccount`),
            "payment-card": t(`sandbox.agentPrivacyShield.classes.paymentCard`),
            email: t(`sandbox.agentPrivacyShield.classes.email`),
            phone: t(`sandbox.agentPrivacyShield.classes.phone`),
            address: t(`sandbox.agentPrivacyShield.classes.address`),
        }) satisfies Record<PersonalDataClass, string>,
);

// Which group sent the last write, so a refusal is said in that group and not one a scroll away from the press.
type WriteSource = `shield` | `trusted`;
const writtenFrom = ref<WriteSource>(`shield`);
const write = (from: WriteSource, change: (current: PrivacyShieldPolicy) => PrivacyShieldPolicy): void => {
    writtenFrom.value = from;
    setPolicy(change);
};

const saveNotice = computed(() =>
    shieldRefusal(saveError.value, t(`sandbox.agentPrivacyShield.othersChange`), t(`sandbox.agentPrivacyShield.couldntSave`)),
);
const forgetNotice = computed(() =>
    shieldRefusal(forgetError.value, t(`sandbox.agentPrivacyShield.othersForget`), t(`sandbox.agentPrivacyShield.couldntForget`)),
);

const providers = computed<readonly PrivacyProvider[]>(() => status.value?.providers ?? []);

// Shown while the shield runs, or while it still has something to show: a dataset taught while it was off is still
// there to forget, whatever the switch says.
const showSources = computed(() => running.value || sources.value.length > 0);

// Each taught dataset with its date read once; a date the daemon wrote unreadably is left off rather than drawn wrong.
const datasets = computed(() => sources.value.map((source) => ({ source, time: ledgerTime(source.at) })));

// The agent's own command for teaching a dataset, shown as written rather than translated.
const LEARN_COMMAND = `privacy learn <file> --column …`;
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- Each group waits on its own read, so each stands in whole, drawn as it last looked in this sandbox: their
             rows sit straight in the group, so nothing smaller can hold the imprint. -->
        <Await :of="loaded" imprint="sandbox.agent.privacy-shield">
            <template #fallback><PrivacyShieldRowOutline /></template>
            <template #failed="{ error: unread, retry }">
                <RowGroup :label="t(`sandbox.agentPrivacyShield.title`)">
                    <RowNote variant="block"><Notice tone="danger" :retry>{{ unread }}</Notice></RowNote>
                </RowGroup>
            </template>
            <RowGroup data-setting="privacy-shield-personal-data" :label="t(`sandbox.agentPrivacyShield.title`)">
                <RowNote v-if="error !== undefined" variant="block"
                    ><Notice tone="danger">{{ error }}</Notice></RowNote
                >

                <template v-else>
                    <Row icon="eye-slash" :title="t(`sandbox.agentPrivacyShield.shieldPersonalData`)">
                        <template #hint>
                            <HintLanes
                                :title="t(`sandbox.agentPrivacyShield.hint.title`)"
                                :lanes="[
                                    {
                                        name: t(`sandbox.agentPrivacyShield.hint.sent`),
                                        steps: [
                                            { icon: `user`, text: t(`sandbox.agentPrivacyShield.hint.sample`) },
                                            { icon: `eye-slash`, text: `⟦PERSON_3⟧`, mono: true },
                                        ],
                                    },
                                    {
                                        name: t(`sandbox.agentPrivacyShield.hint.back`),
                                        steps: [
                                            { icon: `eye-slash`, text: `⟦PERSON_3⟧`, mono: true },
                                            { icon: `user`, text: t(`sandbox.agentPrivacyShield.hint.sample`), tone: `good` },
                                        ],
                                    },
                                ]"
                            />
                        </template>
                        <template #control>
                            <SegmentedControl
                                :model-value="mode"
                                :options="MODES"
                                @update:model-value="(next: PrivacyShieldMode) => write(`shield`, (current) => ({ ...current, mode: next }))"
                            />
                        </template>
                        <template v-if="modeNote || (running && status !== undefined)" #below>
                            <div class="flex flex-col gap-1.5 text-2xs text-muted">
                                <p v-if="modeNote">{{ modeNote }}</p>
                                <!-- What the shield has done so far, as plain counts; there is nothing to count while it is off. -->
                                <p v-if="running && status !== undefined" class="flex flex-wrap gap-x-4 gap-y-0.5">
                                    <span>
                                        <span class="text-subtle">{{ t(`sandbox.agentPrivacyShield.tokensGiven`) }}</span>
                                        <span class="ml-1.5 tabular-nums text-content">{{ formatFixed(status.tokens, 0) }}</span>
                                    </span>
                                    <span>
                                        <span class="text-subtle">{{ t(`sandbox.agentPrivacyShield.learnedValues`) }}</span>
                                        <span class="ml-1.5 tabular-nums text-content">{{ formatFixed(status.known, 0) }}</span>
                                    </span>
                                </p>
                            </div>
                        </template>
                    </Row>

                    <template v-if="advanced">
                        <Row icon="search" :title="t(`sandbox.agentPrivacyShield.lookFor`)">
                            <template #hint>
                                <HintLanes
                                    :title="t(`sandbox.agentPrivacyShield.lookForHint.title`)"
                                    :lanes="[
                                        {
                                            name: t(`sandbox.agentPrivacyShield.lookForHint.off`),
                                            steps: [
                                                { icon: `user`, text: t(`sandbox.agentPrivacyShield.hint.sample`) },
                                                { icon: `send`, text: t(`sandbox.agentPrivacyShield.hint.sample`) },
                                            ],
                                        },
                                        {
                                            name: t(`sandbox.agentPrivacyShield.lookForHint.learned`),
                                            steps: [
                                                { icon: `database`, text: t(`sandbox.agentPrivacyShield.hint.sample`) },
                                                { icon: `send`, text: t(`sandbox.agentPrivacyShield.lookForHint.sent`), tone: `faded` },
                                            ],
                                        },
                                    ]"
                                />
                            </template>
                            <template #below>
                                <!-- Checkboxes on a grid, not nine switch rows: the kinds are one choice made nine ways, read together. -->
                                <div class="grid grid-cols-1 gap-x-6 gap-y-2 pointer-coarse:gap-y-4 @md:grid-cols-2 @3xl:grid-cols-3">
                                    <label
                                        v-for="kind in PERSONAL_DATA_CLASSES"
                                        :key="kind"
                                        class="flex cursor-pointer items-center gap-2 text-xs text-content"
                                    >
                                        <Checkbox
                                            :model-value="policy?.classes.includes(kind) ?? false"
                                            binary
                                            size="small"
                                            @update:model-value="(on: unknown) => write(`shield`, (current) => withClass(current, kind, on === true))"
                                        />
                                        <span>{{ KINDS[kind] }}</span>
                                    </label>
                                </div>
                            </template>
                        </Row>

                        <Row icon="image" :title="t(`sandbox.agentPrivacyShield.images`)">
                            <template #hint>
                                <HintLanes
                                    :title="t(`sandbox.agentPrivacyShield.imagesHint.title`)"
                                    :lanes="[
                                        {
                                            steps: [
                                                { icon: `image`, text: t(`sandbox.agentPrivacyShield.imagesHint.read`) },
                                                { icon: `eye-slash`, text: t(`sandbox.agentPrivacyShield.imagesHint.painted`) },
                                                { icon: `send`, text: t(`sandbox.agentPrivacyShield.imagesHint.sent`) },
                                            ],
                                        },
                                    ]"
                                />
                            </template>
                            <template #control>
                                <SegmentedControl
                                    :model-value="images"
                                    :options="IMAGES"
                                    @update:model-value="(next: PrivacyImages) => write(`shield`, (current) => ({ ...current, images: next }))"
                                />
                            </template>
                            <template v-if="imagesNote || ocrMissing" #below>
                                <div class="flex flex-col gap-1.5 text-2xs">
                                    <p v-if="imagesNote" :class="images === `allow` ? `text-warning` : `text-muted`">{{ imagesNote }}</p>
                                    <p v-if="ocrMissing" class="text-warning">{{ t(`sandbox.agentPrivacyShield.noImageReader`) }}</p>
                                </div>
                            </template>
                        </Row>

                        <Row icon="user" :title="t(`sandbox.agentPrivacyShield.names`)">
                            <template #control>
                                <SegmentedControl
                                    :model-value="names"
                                    :options="NAMES"
                                    @update:model-value="(next: PrivacyNames) => write(`shield`, (current) => ({ ...current, names: next }))"
                                />
                            </template>
                            <template v-if="namesNote || nameModelMissing" #below>
                                <div class="flex flex-col gap-1.5 text-2xs text-muted">
                                    <p v-if="namesNote">{{ namesNote }}</p>
                                    <p v-if="nameModelMissing" class="text-warning">{{ t(`sandbox.agentPrivacyShield.noNameModel`) }}</p>
                                </div>
                            </template>
                        </Row>

                        <!-- The lists both ways of finding names read, the model's way included: what they hold, which are on, the
                             owner's own, and a word checked. -->
                        <PrivacyNameDictionary :policy="policy" :ready="ready" @write="(change) => write(`shield`, change)" />

                        <PrivacyRules :policy="policy" :ready="ready" :kinds="KINDS" @write="(change) => write(`shield`, change)" />

                        <PrivacyNeverMasked
                            :allow="policy?.allow"
                            :ready="ready"
                            @write="(change) => write(`shield`, (current) => ({ ...current, allow: change(current.allow) }))"
                        />

                        <!-- Everything above, tried on a text: what would be masked and what found it. -->
                        <PrivacyTryShield :policy="policy" />
                    </template>

                    <RowNote v-if="saveNotice !== undefined && writtenFrom === `shield`" variant="block"><Notice :of="saveNotice" /></RowNote>
                </template>
            </RowGroup>
        </Await>

        <PrivacyTrustedProviders
            v-if="advanced && status !== undefined"
            :providers="providers"
            :policy="policy"
            :ready="ready"
            :notice="writtenFrom === `trusted` ? saveNotice : undefined"
            @write="(change) => write(`trusted`, change)"
        />

        <!-- What went out unmasked anyway, and the session that teaches the shield to catch more like it. -->
        <PrivacyLeaks v-if="advanced && running && status !== undefined" :status="status" :kinds="KINDS" />

        <!-- The note on how a dataset arrives is drawn under the outline too, as it is under the list. -->
        <Await v-if="advanced && showSources" :of="listed" imprint="sandbox.agent.privacy-datasets">
            <template #fallback>
                <RowGroup :label="t(`sandbox.agentPrivacyShield.datasets`)">
                    <SkeletonRows :rows="2" description />
                    <RowNote>
                        <i18n-t keypath="sandbox.agentPrivacyShield.datasetsNote" tag="span" scope="global">
                            <template #command
                                ><code class="ui-code whitespace-nowrap">{{ LEARN_COMMAND }}</code></template
                            >
                        </i18n-t>
                    </RowNote>
                </RowGroup>
            </template>
            <template #failed="{ error: unread, retry }">
                <RowGroup :label="t(`sandbox.agentPrivacyShield.datasets`)">
                    <RowNote variant="block"><Notice tone="danger" :retry>{{ unread }}</Notice></RowNote>
                </RowGroup>
            </template>
            <RowGroup :label="t(`sandbox.agentPrivacyShield.datasets`)">
                <RowNote v-if="sourcesError !== undefined" variant="block"
                    ><Notice tone="danger">{{ sourcesError }}</Notice></RowNote
                >

                <template v-else>
                    <RowNote v-if="sources.length === 0" variant="empty">{{ t(`sandbox.agentPrivacyShield.noDatasets`) }}</RowNote>

                    <Row v-for="row in datasets" :key="row.source.source" icon="database">
                        <template #title>
                            <span class="block truncate font-mono text-xs" v-tooltip.top.overflow="row.source.source">{{ row.source.source }}</span>
                        </template>
                        <template #description>{{
                            t(`sandbox.agentPrivacyShield.valuesCount`, { count: formatFixed(row.source.count, 0) }, row.source.count)
                        }}</template>
                        <template v-if="row.time !== undefined" #meta>
                            <span v-tooltip.top="formatDateTime(row.time)">{{ formatDate(row.time) }}</span>
                        </template>
                        <template #control>
                            <Button size="small" tier="quiet" @click="() => forget(row.source.source)">
                                {{ t(`sandbox.agentPrivacyShield.forget`) }}
                            </Button>
                        </template>
                    </Row>
                </template>

                <!-- How a dataset gets here, since nothing on this page adds one: the agent teaches it from a file it can read. -->
                <RowNote>
                    <i18n-t keypath="sandbox.agentPrivacyShield.datasetsNote" tag="span" scope="global">
                        <template #command
                            ><code class="ui-code whitespace-nowrap">{{ LEARN_COMMAND }}</code></template
                        >
                    </i18n-t>
                </RowNote>

                <RowNote v-if="forgetNotice !== undefined" variant="block"><Notice :of="forgetNotice" /></RowNote>
            </RowGroup>
        </Await>
    </div>
</template>
