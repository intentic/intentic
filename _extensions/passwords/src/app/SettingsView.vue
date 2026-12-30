<!-- Passwords' settings on this computer: whether anything is asked (Intentic OS), where passwords are remembered from, how it unlocks and locks (Windows Hello, the passphrase), the recovery key as the passphrase's backup, places never saved for, and import. -->
<script setup lang="ts">
import { Button, Icon, messageOr, Meter, Notice, Row, RowGroup, RowNote, Section, SegmentedControl, ToggleSwitch, ui } from "@intentic/extension-ui";
import type { KeyringOrigin } from "@intentic/sandbox-contract/schemas/keyring";
import { originKey } from "@intentic/sandbox-contract/policy/keyring-origins";
import { computed, onMounted, ref, shallowRef } from "vue";
import { t } from "../i18n.js";
import { useComfort } from "./comfort.js";
import ImportPanel from "./ImportPanel.vue";
import PassphraseForm from "./PassphraseForm.vue";
import type {
    FixProgress,
    KeyringUpdate,
    PasswordsPort,
    PasswordsSettings,
    PasswordsSettingsPatch,
    Posture,
    RememberSource,
    SourceStatus,
    StatusFix,
    UnlockWay,
    VaultPlatform,
} from "./port.js";
import { browserLines } from "./browsers/stores.js";
import { fixProgressLine, fixProgressPercent, inWindowsWords, nextUnlockLine, originLabel } from "./words.js";

const {
    port,
    unlock,
    platform,
    helloAddable = false,
    masterPassword,
    keyringUpdate,
} = defineProps<{
    port: PasswordsPort;
    unlock: readonly UnlockWay[];
    /** The computer's system: Windows words Hello into what unlocking and the recovery key are for; Linux, polkit's check. */
    platform?: VaultPlatform | undefined;
    /** Windows Hello signs here and the vault was set up without it. */
    helloAddable?: boolean;
    /** Whether a passphrase is set; undefined where the keyring cannot keep one. */
    masterPassword?: boolean | undefined;
    /** The keyring here predates the passphrase or is behind the agent, and this updates it (port.ts `keyringUpdate`). */
    keyringUpdate?: KeyringUpdate | undefined;
}>();
const emit = defineEmits<{ changed: []; close: [] }>();

const settings = shallowRef<PasswordsSettings | undefined>(undefined);
const sources = shallowRef<readonly SourceStatus[]>([]);
const error = ref<string | undefined>(undefined);
const waiting = ref<string | undefined>(undefined);

const read = async (): Promise<void> => {
    try {
        [settings.value, sources.value] = await Promise.all([port.settings(), port.sources()]);
    } catch (failure) {
        error.value = messageOr(failure, t(`app.error.read`));
    }
};
onMounted(read);

const act = async (what: string, task: () => Promise<void>): Promise<void> => {
    waiting.value = what;
    error.value = undefined;
    try {
        await task();
        emit(`changed`);
    } catch (failure) {
        error.value = messageOr(failure, t(`app.error.act`));
    } finally {
        waiting.value = undefined;
    }
};

const update = (what: string, patch: PasswordsSettingsPatch): Promise<void> =>
    act(what, async () => {
        settings.value = await port.updateSettings(patch);
    });

// A switch turned on for a source not yet in place sets it up first: the browser's permission, askpass.
const toggleSource = (source: SourceStatus, on: boolean): Promise<void> =>
    act(`source:${source.source}`, async () => {
        if (on && !source.ready) {
            await port.setUpSource(source.source);
        }
        settings.value = await port.updateSettings({ remember: { [source.source]: on } });
        sources.value = await port.sources();
    });
const setUp = (source: RememberSource): Promise<void> =>
    act(`source:${source}`, async () => {
        await port.setUpSource(source);
        sources.value = await port.sources();
    });

// What stands in the way of a source, or what it is: its switch already says whether it is on.
const sourceSays = (source: SourceStatus): string => {
    if (!source.available) {
        return source.why ?? t(`app.settings.unavailable`);
    }
    if (!source.ready) {
        return source.asks ?? t(`app.settings.sourceHelp.${source.source}`);
    }
    return onOs.value && source.source === `browser` ? t(`app.settings.browserOfSystem`) : t(`app.settings.sourceHelp.${source.source}`);
};

/* COMFORT OR SECURE (Intentic OS). Secure asks for a passphrase, so choosing it where none is set asks for one first and
   turns it on with it; going back is one yes at the computer. */
const onOs = computed(() => platform === `intentic-os`);
const comfort = useComfort();
const POSTURES = [`comfort`, `secure`] as const satisfies readonly Posture[];
const postureOptions = computed(() => POSTURES.map((value) => ({ value, label: t(`app.settings.${value}`) })));
const choosingSecure = ref(false);
const choosePosture = (next: Posture): void => {
    if (waiting.value !== undefined) {
        return;
    }
    choosingSecure.value = next === `secure` && settings.value?.posture !== `secure` && masterPassword !== true;
    if (!choosingSecure.value && next !== settings.value?.posture) {
        void update(`posture`, { posture: next });
    }
};
const turnOnSecure = (passphrase: string): Promise<void> =>
    act(`posture`, async () => {
        await port.setMasterPassword?.(passphrase);
        settings.value = await port.updateSettings({ posture: `secure` });
        choosingSecure.value = false;
    });

const LOCK_MINUTES = [5, 15, 30, 60, 240, 720] as const;
const lockOptions = computed(() =>
    LOCK_MINUTES.map((minutes) => ({
        value: minutes,
        label: minutes < 60 ? t(`app.settings.minutes`, { count: minutes }, minutes) : t(`app.settings.hours`, { count: minutes / 60 }, minutes / 60),
    })),
);
const onLockMinutes = (event: Event): void => {
    if (event.target instanceof HTMLSelectElement) {
        void update(`autoLock`, { autoLockMinutes: Number(event.target.value) });
    }
};

/* STAYING UNLOCKED (a keyring from 2026-12-21 on; absent from an older one, which offers neither choice): days an unlock
   lasts across restarts, 0 for the auto-lock above, and how long one password is not asked about again once confirmed.
   Raising either is asked on the computer, which the waiting state shows. A value set elsewhere is offered as it is. */
const KEEP_DAYS = [1, 7, 30] as const;
const UNTIL_LOCK = 3650;
const ASK_AGAIN = [0, 5, 10, 30] as const;
type Choice = { readonly value: number; readonly label: string };
const withCurrent = (options: readonly Choice[], current: number | undefined, label: (value: number) => string): Choice[] =>
    current === undefined || options.some((option) => option.value === current) ? [...options] : [...options, { value: current, label: label(current) }];
const dayLabel = (days: number): string => t(`app.settings.days`, { count: days }, days);
const keepOptions = computed(() =>
    withCurrent(
        [...KEEP_DAYS.map((days) => ({ value: days, label: dayLabel(days) })), { value: UNTIL_LOCK, label: t(`app.settings.untilLock`) }, { value: 0, label: t(`app.settings.lockAfterChoice`) }],
        settings.value?.keepUnlockedDays,
        dayLabel,
    ),
);
const askLabel = (minutes: number): string => (minutes === 0 ? t(`app.settings.askEveryTime`) : t(`app.settings.askAfter`, { count: minutes }, minutes));
const askOptions = computed(() => withCurrent(ASK_AGAIN.map((minutes) => ({ value: minutes, label: askLabel(minutes) })), settings.value?.askAgainMinutes, askLabel));
// The auto-lock's minutes matter only where an unlock does not last for days.
const locksAfterMinutes = computed(() => (settings.value?.keepUnlockedDays ?? 0) === 0);
const onSelect =
    (what: `keepUnlocked` | `askAgain`) =>
    (event: Event): void => {
        if (event.target instanceof HTMLSelectElement) {
            const value = Number(event.target.value);
            void update(what, what === `keepUnlocked` ? { keepUnlockedDays: value } : { askAgainMinutes: value });
        }
    };
const lockCost = computed(() => nextUnlockLine(unlock, platform));

// On Linux the daily unlock is polkit's check, which the keyring's `unlock` does not list (it names Hello and the
// passphrase alone): the system says it.
const unlockNote = computed(() => {
    if (unlock.includes(`hello`)) {
        return t(`app.settings.hello`);
    }
    if (unlock.includes(`polkit`) || platform === `linux`) {
        return t(`app.settings.polkit`);
    }
    if (masterPassword === undefined) {
        return t(`app.settings.unlockRecoveryOld`);
    }
    return masterPassword ? t(`app.settings.unlockPassphrase`) : t(`app.settings.unlockRecovery`);
});

const passphraseOn = computed(() => {
    if (onOs.value) {
        return t(`app.settings.passphraseForgotten`);
    }
    return inWindowsWords(platform) ? t(`app.settings.passphraseOn`) : t(`app.settings.passphraseOnNoHello`);
});

/* WINDOWS HELLO, turned on for a vault set up without it. A keyring behind the agent may be what fails it (1.436.0
   could not read the key Windows made, 2026-12-05), so its refusal points at the update offered just above. */
const addHello = (): Promise<void> =>
    act(`hello`, async () => {
        try {
            await port.addHello?.();
        } catch (failure) {
            const available = keyringUpdate?.available;
            throw available === undefined ? failure : new Error(`${messageOr(failure, t(`app.error.act`))} ${t(`app.settings.helloTryUpdate`, { available })}`);
        }
    });

/* THE PASSPHRASE: typed twice in its own small form (PassphraseForm), sent once, gone from the page when it closes. It
   is set or changed here, never taken away: without it the recovery key, meant as its backup, would be asked daily. */
const canPassphrase = computed(() => masterPassword !== undefined && port.setMasterPassword !== undefined);
const passphraseOpen = ref(false);
const savePassphrase = (passphrase: string): Promise<void> =>
    act(`passphrase`, async () => {
        await port.setMasterPassword?.(passphrase);
        passphraseOpen.value = false;
    });

/* A KEYRING FROM BEFORE THE PASSPHRASE, or behind the agent: its update offered where the passphrase would be, or above
   Windows Hello, each stage said as it is reached (a prompt on this computer, then Windows' administrator prompt). The
   status read again after it brings the passphrase row, or drops the update's. */
const behindAgent = computed(() => (masterPassword !== undefined ? keyringUpdate?.available : undefined));
// The stage running now, said as "Step 1 of 4 · Download and verify the new version · 42% of 45 MB", and the bar under
// it while the stage counts: a download over a slow line takes minutes, and a still line reads as stuck.
const updateStep = ref<string | undefined>(undefined);
const updating = computed(() => (waiting.value === `update` ? updateStep.value : undefined));
const updatePercent = ref<number | undefined>(undefined);
const stepLine = (fix: StatusFix, id: string, progress: FixProgress | undefined): string | undefined => {
    const steps = fix.steps ?? [];
    const index = steps.findIndex((known) => known.id === id);
    const step = steps[index];
    if (step === undefined) {
        return undefined;
    }
    const parts = [t(`app.fix.stepOf`, { step: index + 1, count: steps.length }), step.hint ?? step.label];
    if (progress !== undefined) {
        parts.push(fixProgressLine(progress));
    }
    return parts.join(` · `);
};
const runUpdate = (fix: StatusFix): Promise<void> =>
    act(`update`, async () => {
        try {
            await fix.run((id, progress) => {
                const line = stepLine(fix, id, progress);
                if (line !== undefined) {
                    updateStep.value = line;
                    updatePercent.value = fixProgressPercent(progress);
                }
            });
        } finally {
            updateStep.value = undefined;
            updatePercent.value = undefined;
        }
    });

const forget = (origin: KeyringOrigin): Promise<void> =>
    update(`never:${originKey(origin)}`, { neverSave: (settings.value?.neverSave ?? []).filter((known) => originKey(known) !== originKey(origin)) });
</script>

<template>
    <section class="ui-softscroll flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto pb-10 pr-1" :aria-label="t(`app.settings.title`)">
        <header class="flex items-center gap-2">
            <button type="button" :class="ui.iconButton({ size: `lg` }, `-ml-1.5`)" :aria-label="t(`app.back`)" @click="emit(`close`)">
                <Icon name="arrow-left" />
            </button>
            <h2 class="text-lg font-semibold text-content">{{ t(`app.settings.title`) }}</h2>
        </header>

        <Notice v-if="error" tone="danger" size="sm" @dismiss="error = undefined">{{ error }}</Notice>

        <!-- Where the system can tell the app from any other program, the person chooses whether anything is asked at all. -->
        <RowGroup v-if="settings?.posture" :label="t(`app.settings.asking`)">
            <Row icon="shield" :title="t(`app.settings.askingFor`)" :description="t(`app.settings.postures.${choosingSecure ? `secure` : settings.posture}`)" data-setting="posture">
                <template #control>
                    <Icon v-if="waiting === `posture`" name="spinner" spin class="text-info" />
                    <SegmentedControl
                        :model-value="choosingSecure ? `secure` : settings.posture"
                        :options="postureOptions"
                        :aria-label="t(`app.settings.asking`)"
                        @update:model-value="choosePosture"
                    />
                </template>
                <template v-if="choosingSecure" #below>
                    <PassphraseForm
                        :submit-label="t(`app.settings.secureTurnOn`)"
                        :busy="waiting === `posture`"
                        :disabled="waiting !== undefined"
                        :help="t(`app.settings.passphraseForgotten`)"
                        cancellable
                        @submit="turnOnSecure"
                        @cancel="choosingSecure = false"
                    />
                </template>
            </Row>
        </RowGroup>

        <RowGroup :label="t(`app.settings.remember`)">
            <Row
                v-for="source in sources"
                :key="source.source"
                :title="source.detail && browserLines(source).length === 0 ? `${t(`app.settings.sources.${source.source}`)} · ${source.detail}` : t(`app.settings.sources.${source.source}`)"
                :description="sourceSays(source)"
            >
                <template #control>
                    <Icon v-if="waiting === `source:${source.source}`" name="spinner" spin class="text-info" />
                    <Button
                        v-if="source.available && source.on && !source.ready"
                        tier="boring"
                        size="small"
                        :label="t(`app.settings.setUp`)"
                        :disabled="waiting !== undefined"
                        @click="setUp(source.source)"
                    />
                    <ToggleSwitch
                        :model-value="source.on"
                        :disabled="!source.available || waiting !== undefined"
                        :aria-label="t(`app.settings.sources.${source.source}`)"
                        @update:model-value="(on: boolean) => toggleSource(source, on)"
                    />
                </template>
                <template v-if="browserLines(source).length > 0 || (source.ready && source.pending)" #below>
                    <p v-for="line in browserLines(source)" :key="line.text" class="text-2xs" :class="line.tone">{{ line.text }}</p>
                    <p v-if="source.ready && source.pending" class="text-2xs text-warning">{{ source.pending }}</p>
                </template>
            </Row>
        </RowGroup>

        <RowGroup v-if="settings && !comfort" :label="t(`app.settings.unlock`)">
            <RowNote v-if="!onOs">{{ unlockNote }}</RowNote>
            <Row
                v-if="keyringUpdate && behindAgent"
                :title="t(`app.settings.updateTitle`, { available: behindAgent })"
                :description="updating ?? t(`app.settings.updateReady`, { version: keyringUpdate.version, available: behindAgent })"
                data-keyring-update
            >
                <template #control><Button tier="accent" size="small" :label="keyringUpdate.fix.label" :loading="waiting === `update`" :disabled="waiting !== undefined" @click="runUpdate(keyringUpdate.fix)" /></template>
                <template v-if="updating && updatePercent !== undefined" #below><Meter class="w-full max-w-xs" :value="updatePercent / 100" :label="keyringUpdate.fix.label" /></template>
            </Row>
            <Row v-if="helloAddable && port.addHello" :title="t(`app.settings.helloOff`)">
                <template #control><Button tier="accent" size="small" :label="t(`app.hello.turnOn`)" :loading="waiting === `hello`" :disabled="waiting !== undefined" @click="addHello()" /></template>
            </Row>
            <Row
                v-if="masterPassword === undefined && keyringUpdate"
                :title="t(`app.settings.passphraseTitle`)"
                :description="updating ?? t(`app.settings.passphraseNeedsUpdate`, { version: keyringUpdate.version })"
            >
                <template #control><Button tier="accent" size="small" :label="keyringUpdate.fix.label" :loading="waiting === `update`" :disabled="waiting !== undefined" @click="runUpdate(keyringUpdate.fix)" /></template>
                <template v-if="updating && updatePercent !== undefined" #below><Meter class="w-full max-w-xs" :value="updatePercent / 100" :label="keyringUpdate.fix.label" /></template>
            </Row>
            <Row v-if="canPassphrase" :title="t(`app.settings.passphraseTitle`)" :description="masterPassword ? passphraseOn : t(`app.settings.passphraseOff`)">
                <template #control>
                    <Button
                        v-if="!passphraseOpen"
                        :tier="masterPassword ? `boring` : `accent`"
                        size="small"
                        :label="masterPassword ? t(`app.settings.passphraseChange`) : t(`app.settings.passphraseSet`)"
                        :disabled="waiting !== undefined"
                        @click="passphraseOpen = true"
                    />
                </template>
                <template v-if="passphraseOpen" #below>
                    <PassphraseForm
                        :submit-label="t(`app.save`)"
                        :busy="waiting === `passphrase`"
                        :disabled="waiting !== undefined"
                        :help="onOs ? undefined : t(`app.settings.passphraseHelp`)"
                        cancellable
                        @submit="savePassphrase"
                        @cancel="passphraseOpen = false"
                    />
                </template>
            </Row>
            <Row
                v-if="settings.keepUnlockedDays !== undefined"
                as="label"
                :title="t(`app.settings.stayUnlocked`)"
                :description="locksAfterMinutes ? lockCost : `${t(`app.settings.stayUnlockedHelp`)} ${lockCost}`"
                data-setting="keep-unlocked"
            >
                <template #control>
                    <Icon v-if="waiting === `keepUnlocked`" name="spinner" spin class="text-info" />
                    <select :class="ui.input({ size: `sm` }, `w-auto`)" :value="settings.keepUnlockedDays" :disabled="waiting !== undefined" @change="onSelect(`keepUnlocked`)($event)">
                        <option v-for="option in keepOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                </template>
            </Row>
            <Row v-if="locksAfterMinutes" as="label" :title="t(`app.settings.autoLock`)" data-setting="auto-lock">
                <template #control>
                    <Icon v-if="waiting === `autoLock`" name="spinner" spin class="text-info" />
                    <select :class="ui.input({ size: `sm` }, `w-auto`)" :value="settings.autoLockMinutes" :disabled="waiting !== undefined" @change="onLockMinutes">
                        <option v-for="option in lockOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                </template>
            </Row>
            <Row v-if="settings.askAgainMinutes !== undefined" as="label" :title="t(`app.settings.askAgain`)" data-setting="ask-again">
                <template #control>
                    <Icon v-if="waiting === `askAgain`" name="spinner" spin class="text-info" />
                    <select :class="ui.input({ size: `sm` }, `w-auto`)" :value="settings.askAgainMinutes" :disabled="waiting !== undefined" @change="onSelect(`askAgain`)($event)">
                        <option v-for="option in askOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                </template>
            </Row>
        </RowGroup>

        <Section v-if="!onOs" :label="t(`app.settings.recovery`)" :heading="3">
            <p class="text-xs text-muted">{{ inWindowsWords(platform) ? t(`app.settings.recoveryHelp`) : t(`app.settings.recoveryHelpNoHello`) }}</p>
        </Section>

        <Section v-if="settings" :label="t(`app.settings.neverSave`)" :heading="3">
            <p v-if="settings.neverSave.length === 0" class="text-xs text-muted">{{ t(`app.settings.neverSaveEmpty`) }}</p>
            <div v-else class="flex flex-wrap gap-1.5">
                <span v-for="origin in settings.neverSave" :key="originKey(origin)" :class="ui.chip({ trail: true })">
                    {{ originLabel(origin) }}
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `xs` })"
                        :aria-label="t(`app.edit.removePlace`, { place: originLabel(origin) })"
                        :disabled="waiting !== undefined"
                        @click="forget(origin)"
                    >
                        <Icon name="times" />
                    </button>
                </span>
            </div>
        </Section>

        <Section :label="t(`app.settings.import`)" :heading="3">
            <p class="text-xs text-muted">{{ t(`app.settings.importHelp`) }}</p>
            <ImportPanel class="mt-2" :port="port" @imported="emit(`changed`)" />
        </Section>
    </section>
</template>
