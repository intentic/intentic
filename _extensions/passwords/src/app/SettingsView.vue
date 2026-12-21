<!-- Passwords' settings on this computer: where passwords are remembered from, how it unlocks and locks (Windows Hello, the passphrase), the recovery key as the passphrase's backup, places never saved for, and import. -->
<script setup lang="ts">
import { Button, Icon, messageOr, Notice, Section, ToggleSwitch, ui } from "@intentic/extension-ui";
import type { KeyringOrigin } from "@intentic/sandbox-contract/schemas/keyring";
import { originKey } from "@intentic/sandbox-contract/policy/keyring-origins";
import { computed, onMounted, ref, shallowRef } from "vue";
import { t } from "../i18n.js";
import ImportPanel from "./ImportPanel.vue";
import PassphraseForm from "./PassphraseForm.vue";
import type {
    FixProgress,
    KeyringUpdate,
    PasswordsPort,
    PasswordsSettings,
    PasswordsSettingsPatch,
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

const sourceState = (source: SourceStatus): string => {
    if (!source.available) {
        return source.why ?? t(`app.settings.unavailable`);
    }
    if (!source.ready) {
        return source.asks ?? t(`app.settings.setUp`);
    }
    return source.on ? t(`app.settings.on`) : t(`app.settings.off`);
};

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

const passphraseOn = computed(() => (inWindowsWords(platform) ? t(`app.settings.passphraseOn`) : t(`app.settings.passphraseOnNoHello`)));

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

        <Section :label="t(`app.settings.remember`)" :heading="3">
            <p class="text-xs text-muted">{{ t(`app.settings.rememberHelp`) }}</p>
            <div class="mt-3 flex flex-col divide-y divide-line-subtle rounded-xl border border-line-subtle bg-card">
                <div v-for="source in sources" :key="source.source" class="flex items-center gap-3 px-4 py-3">
                    <div class="flex min-w-0 flex-1 flex-col">
                        <span class="text-sm text-content">
                            {{ t(`app.settings.sources.${source.source}`) }}<span v-if="source.detail && browserLines(source).length === 0" class="text-muted"> · {{ source.detail }}</span>
                        </span>
                        <span class="text-2xs text-subtle">{{ t(`app.settings.sourceHelp.${source.source}`) }}</span>
                        <span class="text-2xs" :class="source.available ? `text-muted` : `text-subtle`">{{ sourceState(source) }}</span>
                        <span v-for="line in browserLines(source)" :key="line.text" class="text-2xs" :class="line.tone">{{ line.text }}</span>
                        <span v-if="source.ready && source.pending" class="text-2xs text-warning">{{ source.pending }}</span>
                    </div>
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
                </div>
            </div>
        </Section>

        <Section v-if="settings" :label="t(`app.settings.unlock`)" :heading="3">
            <p class="text-xs text-muted">{{ unlockNote }}</p>
            <div class="mt-3 flex flex-col divide-y divide-line-subtle rounded-xl border border-line-subtle bg-card">
                <div v-if="keyringUpdate && behindAgent" class="flex items-center gap-3 px-4 py-3" data-keyring-update>
                    <div class="flex min-w-0 flex-1 flex-col">
                        <span class="text-sm text-content">{{ t(`app.settings.updateTitle`, { available: behindAgent }) }}</span>
                        <span class="text-2xs" :class="waiting === `update` ? `text-info` : `text-subtle`">
                            {{ (waiting === `update` ? updateStep : undefined) ?? t(`app.settings.updateReady`, { version: keyringUpdate.version, available: behindAgent }) }}
                        </span>
                        <span v-if="waiting === `update` && updatePercent !== undefined" class="mt-1.5 h-1 w-full max-w-xs overflow-hidden rounded-full bg-line" role="progressbar" :aria-valuenow="Math.floor(updatePercent)" aria-valuemin="0" aria-valuemax="100">
                            <span class="block h-full rounded-full bg-info transition-[width] duration-300" :style="{ width: `${updatePercent}%` }" />
                        </span>
                    </div>
                    <Button
                        tier="accent"
                        size="small"
                        :label="keyringUpdate.fix.label"
                        :loading="waiting === `update`"
                        :disabled="waiting !== undefined"
                        @click="runUpdate(keyringUpdate.fix)"
                    />
                </div>
                <div v-if="helloAddable && port.addHello" class="flex items-center gap-3 px-4 py-3">
                    <div class="flex min-w-0 flex-1 flex-col">
                        <span class="text-sm text-content">{{ t(`app.settings.helloOff`) }}</span>
                        <span class="text-2xs text-subtle">{{ t(`app.settings.helloOffHelp`) }}</span>
                    </div>
                    <Button tier="accent" size="small" :label="t(`app.hello.turnOn`)" :loading="waiting === `hello`" :disabled="waiting !== undefined" @click="addHello()" />
                </div>
                <div v-if="masterPassword === undefined && keyringUpdate" class="flex items-center gap-3 px-4 py-3">
                    <div class="flex min-w-0 flex-1 flex-col">
                        <span class="text-sm text-content">{{ t(`app.settings.passphraseTitle`) }}</span>
                        <span class="text-2xs" :class="waiting === `update` ? `text-info` : `text-warning`">
                            {{ (waiting === `update` ? updateStep : undefined) ?? t(`app.settings.passphraseNeedsUpdate`, { version: keyringUpdate.version }) }}
                        </span>
                        <span v-if="waiting === `update` && updatePercent !== undefined" class="mt-1.5 h-1 w-full max-w-xs overflow-hidden rounded-full bg-line" role="progressbar" :aria-valuenow="Math.floor(updatePercent)" aria-valuemin="0" aria-valuemax="100">
                            <span class="block h-full rounded-full bg-info transition-[width] duration-300" :style="{ width: `${updatePercent}%` }" />
                        </span>
                    </div>
                    <Button
                        tier="accent"
                        size="small"
                        :label="keyringUpdate.fix.label"
                        :loading="waiting === `update`"
                        :disabled="waiting !== undefined"
                        @click="runUpdate(keyringUpdate.fix)"
                    />
                </div>
                <div v-if="canPassphrase" class="flex flex-col gap-3 px-4 py-3">
                    <div class="flex items-center gap-3">
                        <div class="flex min-w-0 flex-1 flex-col">
                            <span class="text-sm text-content">{{ t(`app.settings.passphraseTitle`) }}</span>
                            <span class="text-2xs" :class="masterPassword ? `text-subtle` : `text-warning`">
                                {{ masterPassword ? passphraseOn : t(`app.settings.passphraseOff`) }}
                            </span>
                        </div>
                        <Button
                            v-if="!passphraseOpen"
                            :tier="masterPassword ? `boring` : `accent`"
                            size="small"
                            :label="masterPassword ? t(`app.settings.passphraseChange`) : t(`app.settings.passphraseSet`)"
                            :disabled="waiting !== undefined"
                            @click="passphraseOpen = true"
                        />
                    </div>
                    <PassphraseForm
                        v-if="passphraseOpen"
                        :submit-label="t(`app.save`)"
                        :busy="waiting === `passphrase`"
                        :disabled="waiting !== undefined"
                        :help="t(`app.settings.passphraseHelp`)"
                        cancellable
                        @submit="savePassphrase"
                        @cancel="passphraseOpen = false"
                    />
                </div>
                <label v-if="settings.keepUnlockedDays !== undefined" class="flex items-center gap-3 px-4 py-3" data-setting="keep-unlocked">
                    <span class="flex min-w-0 flex-1 flex-col">
                        <span class="text-sm text-content">{{ t(`app.settings.stayUnlocked`) }}</span>
                        <span class="text-2xs text-subtle">{{ locksAfterMinutes ? lockCost : `${t(`app.settings.stayUnlockedHelp`)} ${lockCost}` }}</span>
                    </span>
                    <Icon v-if="waiting === `keepUnlocked`" name="spinner" spin class="text-info" />
                    <select :class="ui.input({ size: `sm` }, `w-auto`)" :value="settings.keepUnlockedDays" :disabled="waiting !== undefined" @change="onSelect(`keepUnlocked`)($event)">
                        <option v-for="option in keepOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                </label>
                <label v-if="locksAfterMinutes" class="flex items-center gap-3 px-4 py-3">
                    <span class="flex-1 text-sm text-content">{{ t(`app.settings.autoLock`) }}</span>
                    <Icon v-if="waiting === `autoLock`" name="spinner" spin class="text-info" />
                    <select :class="ui.input({ size: `sm` }, `w-auto`)" :value="settings.autoLockMinutes" :disabled="waiting !== undefined" @change="onLockMinutes">
                        <option v-for="option in lockOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                </label>
                <label v-if="settings.askAgainMinutes !== undefined" class="flex items-center gap-3 px-4 py-3" data-setting="ask-again">
                    <span class="flex min-w-0 flex-1 flex-col">
                        <span class="text-sm text-content">{{ t(`app.settings.askAgain`) }}</span>
                        <span class="text-2xs text-subtle">{{ t(`app.settings.askAgainHelp`) }}</span>
                    </span>
                    <Icon v-if="waiting === `askAgain`" name="spinner" spin class="text-info" />
                    <select :class="ui.input({ size: `sm` }, `w-auto`)" :value="settings.askAgainMinutes" :disabled="waiting !== undefined" @change="onSelect(`askAgain`)($event)">
                        <option v-for="option in askOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                </label>
            </div>
        </Section>

        <Section :label="t(`app.settings.recovery`)" :heading="3">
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
