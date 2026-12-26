<script setup lang="ts">
import { extensionIdOf } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { REVIEW_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { type AgentRunChoice, StatusBadge, timeAgo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import ActionLink from "../../../../components/ActionLink.vue";
import { progressFigure } from "../../../../components/progress/progress";
import { here, page } from "../../../../lib/routes/links";
import { startAgent } from "../../../../models/fleet/agentActions";
import { useAgents } from "../../../../models/fleet/useAgents";
import { updateBrief } from "../../../../models/sandbox/extensionBrief";
import StartAgentButton from "../../../../parts/fleet/StartAgentButton.vue";
import { navigation } from "../../../../workbench/navigation/navigation";
import AccessDiff from "../detail/AccessDiff.vue";
import ExtensionUpdateButton from "./ExtensionUpdateButton.vue";
import { useUpdateOffer } from "./updateOffer";

// The release on offer, inside the extension's card under its name, as one block read top to bottom and taken where it
// is read: which version it is and the Update that takes it on one line, who looked at it under that, then what it would
// newly reach, read as the page opens. The build it replaces is the card's own Version, right below. Why an automatic
// update left it to a person is not said in words: the new reach or the app it needs is the reason, drawn here, and a
// failed attempt says its own error when the press tries again.

const t = useT();

const { extension } = defineProps<{ extension: ExtensionSummary }>();

const { offer, staging, preview, stage, applyWait } = useUpdateOffer(() => extension);

// Read once per release while the page is open: what Update would approve belongs on screen before the press. A read
// that failed says so in the alerts and is not retried behind the reader's back; the press tries again.
const read = new Set<string>();
watch(
    () => ({ ref: offer.value?.ref, missing: preview.value === undefined, idle: !staging.busy.value && staging.failure.value === undefined }),
    ({ ref, missing, idle }) => {
        if (ref !== undefined && missing && idle && !read.has(ref)) {
            read.add(ref);
            void stage();
        }
    },
    { immediate: true },
);

// A release can keep its version string and still be new code; the commit is then the only thing telling them apart.
const target = computed(() => {
    const current = offer.value;
    if (current === undefined) {
        return undefined;
    }
    return current.version === undefined || current.version === extension.manifest.version
        ? { name: current.ref.slice(0, 7), commit: true }
        : { name: `v${current.version}`, commit: false };
});

const verified = computed(() => offer.value?.trust === `verified`);

// An agent's read of the diff: linked when the policy already ran one, offered otherwise. An unregistered conversation
// still resolves by id through the chat route.
const reviewAt = (conversationId: string): string => here(page.agent(conversationId));
const openReview = (conversationId: string): void => {
    const { agentById, show } = useAgents();
    const agent = agentById(conversationId);
    if (agent !== undefined) {
        show(agent);
    } else {
        void navigation().push(reviewAt(conversationId));
    }
};
const readDiff = (run: AgentRunChoice | undefined): void => {
    const current = offer.value;
    if (current === undefined) {
        return;
    }
    startAgent(
        updateBrief({
            label: extensionIdOf(extension.manifest),
            url: current.url,
            fromRef: extension.commit,
            toRef: current.ref,
            path: current.path ?? ``,
        }),
        undefined,
        run,
    );
};
</script>

<template>
    <div v-if="offer && target" class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div class="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
                <h3 class="flex flex-wrap items-center gap-x-2 text-sm font-medium text-content">
                    {{ t(`sandbox.extensionUpdateOffer.newVersion`) }}
                    <span :class="target.commit ? `font-mono` : `tabular-nums`">{{ target.name }}</span>
                    <StatusBadge v-if="offer.securityFix" variant="danger" :label="t(`sandbox.extensionUpdateOffer.securityFix`)" />
                </h3>
                <!-- Once it is being taken, how far that is stands where the reasons to take it stood; the spinner is the button's. -->
                <p v-if="applyWait" class="flex flex-wrap gap-x-2 text-xs text-muted" role="status">
                    {{ t(`sandbox.extensionUpdateOffer.applyingWhat`) }}
                    <span class="tabular-nums" aria-live="off">{{ progressFigure(applyWait) }}</span>
                </p>
                <div v-else class="flex flex-wrap items-center gap-x-3 text-xs text-muted">
                    <span>{{ timeAgo(Date.parse(offer.at), { days: true }) }}</span>
                    <span :class="verified ? `text-success` : ``">
                        {{ verified ? t(`sandbox.extensionUpdateOffer.reviewed`) : t(`sandbox.extensionUpdateOffer.notReviewed`) }}
                    </span>
                    <ActionLink
                        v-if="offer.review"
                        :to="reviewAt(offer.review.conversationId)"
                        class="cursor-pointer rounded text-muted underline decoration-dotted underline-offset-2 transition-colors hover:text-content"
                        @activate="openReview(offer.review.conversationId)"
                    >
                        {{ t(`sandbox.extensionUpdateOffer.agentsReview`) }}
                    </ActionLink>
                    <StartAgentButton v-else :job="REVIEW_JOB" tier="quiet" class="-ml-3" :label="t(`sandbox.extensionUpdateOffer.askAgent`)" @run="readDiff" />
                </div>
            </div>
            <ExtensionUpdateButton class="ml-auto shrink-0" :extension="extension" />
        </div>

        <p v-if="preview && !preview.compatible" class="text-xs text-warning">
            {{ t(`sandbox.extensionUpdateOffer.needsApp`, { engines: preview.engines }) }}
        </p>

        <!-- What it would newly reach, held in the shape it will take while the read is out. -->
        <div v-if="!preview && staging.busy.value" class="flex flex-col gap-2" :aria-label="t(`sandbox.extensionUpdateOffer.reviewingWhat`)">
            <span class="h-3 w-24 animate-pulse rounded bg-content/10" />
            <span class="h-3 w-64 max-w-full animate-pulse rounded bg-content/10" />
        </div>
        <AccessDiff
            v-else-if="preview"
            :added="preview.powers.added"
            :removed="preview.powers.removed"
            :extension="extensionIdOf(extension.manifest)"
            :jobs="preview.modelRoles ?? extension.manifest.contributes?.modelRoles"
        />
    </div>
</template>
