<script setup lang="ts">
import { extensionIdOf } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { timeAgo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import ActionLink from "../../../../components/ActionLink.vue";
import ProgressMeter from "../../../../components/progress/ProgressMeter.vue";
import { here, page } from "../../../../lib/routes/links";
import { startAgent } from "../../../../models/fleet/agentActions";
import { useAgents } from "../../../../models/fleet/useAgents";
import { updateBrief } from "../../../../models/sandbox/extensionBrief";
import { navigation } from "../../../../workbench/navigation/navigation";
import AccessDiff from "../detail/AccessDiff.vue";
import { useUpdateOffer } from "./updateOffer";

// The release on offer, inside the extension's card under its name, as Browse puts what an install waits on: which
// version it moves to, whether a person vouched for it, then what it would newly reach, read as the page opens. The
// press itself is the Update button beside the name (ExtensionUpdateButton). Why an automatic update left it to a person
// is not said in words: the new reach or the app it needs is the reason, drawn here, and a failed attempt says its own
// error when the press tries again.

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

const short = (ref_: string): string => ref_.slice(0, 7);
// A release can keep its version string and still be new code; the commit is then the only thing telling them apart.
const versions = computed(() => {
    const current = offer.value;
    const installed = `v${extension.manifest.version}`;
    if (current === undefined) {
        return undefined;
    }
    if (current.version === undefined) {
        return { shared: undefined, from: installed, to: short(current.ref), mono: true };
    }
    if (current.version === extension.manifest.version) {
        return { shared: installed, from: short(extension.commit), to: short(current.ref), mono: true };
    }
    return { shared: undefined, from: installed, to: `v${current.version}`, mono: false };
});

const verified = computed(() => offer.value?.trust === `verified`);

// An agent's read of the diff: linked when the policy already ran one, offered otherwise. An unregistered conversation
// still resolves by id through the chat route.
const reviewAt = (conversationId: string): string => here(page.agent(conversationId));
const openReview = (conversationId: string): void => {
    const { agentById, open } = useAgents();
    const agent = agentById(conversationId);
    if (agent !== undefined) {
        open(agent);
    } else {
        void navigation().push(reviewAt(conversationId));
    }
};
const readDiff = (): void => {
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
    );
};
</script>

<template>
    <div v-if="offer && versions" class="flex flex-col gap-3 border-t border-line pt-3.5">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
            <span class="flex items-center gap-1.5 tabular-nums">
                <Icon
                    :name="offer.securityFix ? `shield` : `arrow-circle-up`"
                    class="shrink-0"
                    :class="offer.securityFix ? `text-danger` : `text-info`"
                    aria-hidden="true"
                />
                <span v-if="offer.securityFix" class="font-medium text-danger">{{ t(`sandbox.extensionUpdateOffer.securityFix`) }}</span>
                <span v-if="versions.shared" class="text-muted">{{ versions.shared }}</span>
                <span class="text-muted" :class="versions.mono ? `font-mono` : ``">{{ versions.from }}</span>
                <Icon name="arrow-right" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
                <span class="font-medium text-content" :class="versions.mono ? `font-mono` : ``">{{ versions.to }}</span>
            </span>
            <span class="flex items-center gap-1" :class="verified ? `text-success` : `text-muted`">
                <Icon :name="verified ? `check-circle` : `user`" class="shrink-0 text-2xs" aria-hidden="true" />
                {{ verified ? t(`sandbox.extensionUpdateOffer.reviewed`) : t(`sandbox.extensionUpdateOffer.notReviewed`) }}
            </span>
            <span class="text-subtle">{{ timeAgo(Date.parse(offer.at), { days: true }) }}</span>
            <ActionLink
                v-if="offer.review"
                :to="reviewAt(offer.review.conversationId)"
                :class="ui.textButton({ size: `xs` }, `ml-auto`)"
                @activate="openReview(offer.review.conversationId)"
            >
                <Icon name="sparkles" class="text-2xs" aria-hidden="true" />
                {{ t(`sandbox.extensionUpdateOffer.agentsReview`) }}
            </ActionLink>
            <button v-else type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `ml-auto`)" @click="readDiff">
                <Icon name="sparkles" class="text-2xs" aria-hidden="true" />
                {{ t(`sandbox.extensionUpdateOffer.askAgent`) }}
            </button>
        </div>

        <!-- What it would newly reach, held in the shape it will take while the read is out. -->
        <div v-if="!preview && staging.busy.value" class="flex flex-col gap-2" :aria-label="t(`sandbox.extensionUpdateOffer.reviewingWhat`)">
            <span class="h-3 w-24 animate-pulse rounded bg-content/10" />
            <span class="h-3 w-64 max-w-full animate-pulse rounded bg-content/10" />
        </div>
        <AccessDiff
            v-else-if="preview"
            :added="preview.powers.added"
            :removed="preview.powers.removed"
            :unchanged="preview.powers.unchanged.length"
            :extension="extensionIdOf(extension.manifest)"
            :jobs="preview.modelRoles ?? extension.manifest.contributes?.modelRoles"
        />

        <p v-if="preview && !preview.compatible" class="flex items-center gap-1.5 text-xs text-warning">
            <Icon name="exclamation-triangle" class="shrink-0" aria-hidden="true" />
            {{ t(`sandbox.extensionUpdateOffer.needsApp`, { engines: preview.engines }) }}
        </p>

        <ProgressMeter v-if="applyWait" compact :progress="applyWait" :what="t(`sandbox.extensionUpdateOffer.applyingWhat`)" />
    </div>
</template>
