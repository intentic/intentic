<!-- Import from another browser or password manager: a Chromium browser's passwords through its own export (BringIn), Firefox's read straight from its profile on this computer, or a CSV export picked here, seen, then brought in. A file is read here and never kept. -->
<script setup lang="ts">
import { Button, Icon, LeaveAsk, messageOr, Notice, ui } from "@intentic/extension-ui";
import { computed, onMounted, ref, shallowRef } from "vue";
import { t } from "../i18n.js";
import BringIn from "./browsers/BringIn.vue";
import { type ParsedImport, parseImport } from "./import/formats.js";
import type { FirefoxProfile, ImportResult, PasswordsPort, PasswordStore } from "./port.js";

const { port, stores: given } = defineProps<{
    port: Pick<PasswordsPort, `importRows` | `firefoxProfiles` | `importFirefox` | `stores` | `bringIn`>;
    /** The browsers found here, where the host of the panel read them already; else the panel asks. */
    stores?: readonly PasswordStore[] | undefined;
}>();
const emit = defineEmits<{ imported: [result: ImportResult] }>();

const counted = shallowRef<readonly PasswordStore[]>([]);
const stores = computed(() => given ?? counted.value);
const browsers = computed(() => stores.value.filter((store) => store.kind === `chromium` && store.logins !== 0));

const input = ref<HTMLInputElement | undefined>(undefined);
const parsed = shallowRef<ParsedImport | undefined>(undefined);
const result = shallowRef<ImportResult | undefined>(undefined);
const error = ref<string | undefined>(undefined);
const running = ref(false);

// Firefox's profiles with saved passwords, as the port lists them; the one whose primary password is being asked for,
// what is typed into it (here alone, and gone once used), and whether the last one typed was wrong.
const firefox = shallowRef<readonly FirefoxProfile[]>([]);
const firefoxBusy = ref<string | undefined>(undefined);
const asking = ref<string | undefined>(undefined);
const primary = ref(``);
const wrong = ref(false);
// A read of Firefox that failed: the CSV route is said beside the error.
const firefoxFailed = ref(false);

// Whether the last import was a file's, which is left behind holding passwords in plain text.
const fromFile = ref(false);

onMounted(async () => {
    try {
        firefox.value = (await port.firefoxProfiles?.()) ?? [];
    } catch {
        // allow(silent-catch): no Firefox listed leaves the file picker, which is always there
        firefox.value = [];
    }
    if (given === undefined) {
        // allow(silent-catch): no browser counted leaves Firefox and the file picker, which are there anyway
        counted.value = (await port.stores?.().catch(() => [])) ?? [];
    }
});

const firefoxLabel = (profile: FirefoxProfile): string =>
    firefox.value.length > 1 ? t(`app.import.firefoxProfile`, { name: profile.name, count: profile.logins }, profile.logins) : t(`app.import.firefoxFound`, { count: profile.logins }, profile.logins);

const fromFirefox = async (profile: FirefoxProfile): Promise<void> => {
    const importFirefox = port.importFirefox;
    if (importFirefox === undefined || firefoxBusy.value !== undefined) {
        return;
    }
    // A profile known to be locked asks first, rather than failing once to learn it.
    if (profile.primaryPassword && asking.value !== profile.id) {
        asking.value = profile.id;
        primary.value = ``;
        wrong.value = false;
        return;
    }
    const typed = asking.value === profile.id && primary.value !== `` ? primary.value : undefined;
    if (profile.primaryPassword && typed === undefined) {
        return;
    }
    firefoxBusy.value = profile.id;
    error.value = undefined;
    result.value = undefined;
    firefoxFailed.value = false;
    try {
        const answer = await importFirefox(profile.id, typed);
        primary.value = ``;
        if (`primaryPassword` in answer) {
            asking.value = profile.id;
            wrong.value = answer.primaryPassword === `wrong`;
            return;
        }
        asking.value = undefined;
        wrong.value = false;
        fromFile.value = false;
        result.value = answer;
        emit(`imported`, answer);
    } catch (failure) {
        error.value = messageOr(failure, t(`app.error.act`));
        firefoxFailed.value = true;
    } finally {
        firefoxBusy.value = undefined;
    }
};

const onFile = async (event: Event): Promise<void> => {
    const file = event.target instanceof HTMLInputElement ? event.target.files?.[0] : undefined;
    // Cleared at once, so picking the same file again reads it again, and the input holds no file a moment longer.
    if (event.target instanceof HTMLInputElement) {
        event.target.value = ``;
    }
    if (file === undefined) {
        return;
    }
    result.value = undefined;
    error.value = undefined;
    firefoxFailed.value = false;
    const read = parseImport(await file.text());
    parsed.value = read;
    if (read === undefined) {
        error.value = t(`app.import.unknown`);
    }
};

const run = async (): Promise<void> => {
    const rows = parsed.value;
    if (rows === undefined || rows.rows.length === 0) {
        return;
    }
    running.value = true;
    error.value = undefined;
    try {
        result.value = await port.importRows(rows.rows, rows.label);
        fromFile.value = true;
        parsed.value = undefined;
        emit(`imported`, result.value);
    } catch (failure) {
        error.value = messageOr(failure, t(`app.error.act`));
    } finally {
        running.value = false;
    }
};
</script>

<template>
    <div class="flex flex-col gap-3">
        <input ref="input" type="file" accept=".csv,text/csv" class="hidden" @change="onFile" />
        <Notice v-if="error" tone="danger" size="sm" @dismiss="error = undefined">{{ error }}</Notice>
        <BringIn v-if="port.bringIn" :port="port" :stores="browsers" />
        <p v-if="firefoxFailed" class="text-xs text-muted">{{ t(`app.import.firefoxCsv`) }}</p>
        <div v-for="profile in firefox" :key="profile.id" class="flex flex-col gap-2 rounded-lg bg-overlay px-3 py-2" data-testid="firefox-profile">
            <div class="flex flex-wrap items-center gap-2">
                <span class="min-w-0 flex-1 text-xs font-medium text-content">{{ firefoxLabel(profile) }}</span>
                <Button
                    v-if="asking !== profile.id"
                    tier="accent"
                    size="small"
                    :label="t(`app.import.fromFirefox`)"
                    :loading="firefoxBusy === profile.id"
                    :disabled="firefoxBusy !== undefined"
                    @click="fromFirefox(profile)"
                />
            </div>
            <form v-if="asking === profile.id" class="flex w-full max-w-sm flex-col gap-2" @submit.prevent="fromFirefox(profile)">
                <LeaveAsk :when="primary !== `` && firefoxBusy === undefined" @leave="primary = ``" />
                <p class="text-xs text-muted">{{ t(`app.import.primaryPasswordHelp`) }}</p>
                <input
                    v-model="primary"
                    type="password"
                    autocomplete="off"
                    :class="ui.input({ size: `sm` })"
                    :placeholder="t(`app.import.primaryPassword`)"
                    :aria-label="t(`app.import.primaryPassword`)"
                    :aria-invalid="wrong"
                />
                <p class="text-2xs" :class="wrong ? `text-danger` : `text-subtle`">{{ wrong ? t(`app.import.primaryPasswordWrong`) : t(`app.import.firefoxCsv`) }}</p>
                <div class="flex justify-end gap-2">
                    <button type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` })" @click="asking = undefined">{{ t(`app.cancel`) }}</button>
                    <Button type="submit" tier="accent" size="small" :label="t(`app.import.fromFirefox`)" :loading="firefoxBusy === profile.id" :disabled="primary === `` || firefoxBusy !== undefined" />
                </div>
            </form>
        </div>
        <div v-if="parsed && parsed.rows.length > 0" class="flex flex-col gap-1 rounded-lg bg-overlay px-3 py-2 text-xs">
            <span class="font-medium text-content">{{ t(`app.import.found`, { count: parsed.rows.length, format: parsed.label }, parsed.rows.length) }}</span>
            <span v-if="parsed.skipped > 0" class="text-muted">{{ t(`app.import.skipped`, { count: parsed.skipped }, parsed.skipped) }}</span>
        </div>
        <div v-if="result" class="flex flex-col gap-1 text-xs" role="status">
            <span class="flex items-center gap-1.5 text-success"><Icon name="check" />{{ t(`app.import.result`, { ...result }) }}</span>
            <span v-if="fromFile" class="text-muted">{{ t(`app.import.deleteFile`) }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
            <Button :tier="(parsed && parsed.rows.length > 0) || firefox.length > 0 || (port.bringIn && browsers.length > 0) ? `boring` : `accent`" :label="t(`app.import.pick`)" @click="input?.click()">
                <template #icon><Icon name="upload" /></template>
            </Button>
            <Button
                tier="accent"
                v-if="parsed && parsed.rows.length > 0"
                :label="t(`app.import.run`, { count: parsed.rows.length }, parsed.rows.length)"
                :loading="running"
                @click="run()"
            />
        </div>
        <details class="text-xs">
            <summary class="cursor-pointer text-muted hover:text-content">{{ t(`app.import.howTo`) }}</summary>
            <ul class="mt-1.5 flex flex-col gap-1 text-muted">
                <li>{{ t(`app.import.howToChrome`) }}</li>
                <li>{{ t(`app.import.howToFirefox`) }}</li>
                <li>{{ t(`app.import.howToSafari`) }}</li>
                <li>{{ t(`app.import.howToManagers`) }}</li>
            </ul>
        </details>
    </div>
</template>
