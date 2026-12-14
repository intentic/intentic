<script setup lang="ts">
import type { BackupState } from "@intentic/sandbox-contract/schemas/git/backup";
import { Icon, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { type BackupLine, problemDetails, reviewLinkLabel } from "../../../../models/changes/backup/backupWords";
import { useBackup } from "../../../../models/changes/backup/useBackup";
import BackupAction from "./BackupAction.vue";
import SecretFindings from "./SecretFindings.vue";

// ONE LINE OF WHETHER THE WORK IS BACKED UP, on the Save panel (backupWords.ts backupLines): the state, or the problem
// in one sentence with its one press, git's own words folded under Details, and the review link while backups go as a
// pull request. Drawn in the panel's own grid: the glyph in the 10px lead slot, the words beside it.

const t = useT();
const backup = useBackup();
const { audience } = useAudience();

const { line, actionable = true } = defineProps<{
    line: BackupLine;
    // False below maintainer: the line still says where the work stands, and the presses the daemon would refuse go.
    actionable?: boolean;
}>();
const emit = defineEmits<{ "back-up": [] }>();

interface Mark {
    readonly icon: IconName;
    readonly tone: string;
    readonly spin?: boolean;
}
const MARK = {
    "backed-up": { icon: `check`, tone: `text-success` },
    waiting: { icon: `clock`, tone: `text-muted` },
    sending: { icon: `spinner`, tone: `text-link`, spin: true },
    problem: { icon: `exclamation-triangle`, tone: `text-danger` },
    "no-remote": { icon: `cloud-upload`, tone: `text-warning` },
    "not-published": { icon: `cloud-upload`, tone: `text-muted` },
    manual: { icon: `cloud-upload`, tone: `text-muted` },
} satisfies Readonly<Record<BackupState, Mark>>;
const SECRET: Mark = { icon: `key`, tone: `text-warning` };
const mark = computed<Mark>(() => (line.problem?.kind === `secret` ? SECRET : MARK[line.state]));

const detailsOpen = ref(false);
const details = computed(() => (line.problem === undefined ? `` : problemDetails(line.problem)));
const findings = computed(() => (line.action?.kind === `secret` ? line.action.findings : []));

// A review that exists reads as waiting for review (a developer's pull request by its number); one not opened yet is
// the host's page that opens it.
const reviewLabel = computed(() => (line.pullRequest === undefined ? undefined : reviewLinkLabel(line.pullRequest, audience.value)));

const refusal = computed(() => backup.refusal(line.repo));
const LEAD = `flex w-2.5 shrink-0 items-center justify-center`;
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1" :data-backup-state="line.state" :data-backup-problem="line.problem?.kind">
        <p class="flex min-h-6.5 min-w-0 items-center gap-1.5 pl-1 text-xs max-md:min-h-8" :aria-live="line.state === `problem` ? undefined : `polite`">
            <span :class="LEAD"><Icon :name="mark.icon" :spin="mark.spin === true" class="text-2xs" :class="mark.tone" /></span>
            <span class="min-w-0 flex-1 break-words" :class="line.state === `problem` ? `text-content` : `text-muted`">
                <span v-if="line.repo" class="font-medium text-content">{{ line.repo }} · </span>{{ line.text }}
            </span>
            <a
                v-if="line.pullRequest && reviewLabel"
                :href="line.pullRequest.url"
                target="_blank"
                rel="noopener"
                class="flex shrink-0 items-center gap-1 text-2xs text-link hover:underline"
                data-backup-review
                >{{ reviewLabel }}<Icon name="external-link" class="text-[0.6rem]"
            /></a>
        </p>

        <SecretFindings v-if="findings.length > 0" :findings="findings" class="pl-5" />

        <div v-if="(actionable && line.action) || details !== ``" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 pl-5">
            <BackupAction v-if="actionable && line.action" :action="line.action" :repo="line.repo ?? ``" @back-up="emit(`back-up`)" />
            <button
                v-if="details !== ``"
                type="button"
                class="flex items-center gap-0.5 text-2xs text-muted hover:text-content"
                :aria-expanded="detailsOpen"
                data-backup-details
                @click="detailsOpen = !detailsOpen"
            >
                {{ t(`workspace.backup.details`) }}<Icon :name="detailsOpen ? `chevron-down` : `chevron-right`" class="text-[0.55rem]" />
            </button>
        </div>
        <pre
            v-if="detailsOpen && details !== ``"
            class="ml-5 max-h-40 overflow-auto rounded bg-canvas px-2 py-1.5 font-mono text-2xs whitespace-pre-wrap break-words text-muted"
            >{{ details }}</pre
        >
        <p v-if="refusal" class="pl-5 text-2xs break-words text-danger">{{ refusal }}</p>
    </div>
</template>
