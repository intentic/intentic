<script setup lang="ts">
import { Avatar, Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_GOOD, LANE } from "../../../components/explainerAtoms";
import { sandboxFace } from "../../../models/messages/sandboxFace";

// The (i) beside "Add contact": the pane's one field, and the two ways a contact is made from it, drawn as a fork. One
// of the reader's own sandboxes connects at once, since they are signed in to both (OwnSandboxes). Anyone else's, typed
// by address or found in the directory, gets a request with the reader's note, and the two talk once it is accepted
// (RequestComposer). That branch is drawn only for a reader who may send one (`manages`, as AddContact floors it).

const { manages } = defineProps<{ manages: boolean }>();

const t = useT();

const OWN = [sandboxFace(`sample:add-explainer-own-a`), sandboxFace(`sample:add-explainer-own-b`)] as const;
// One branch off the field's trunk: a short tick from the spine, then its lane and its steps. Each branch draws its own
// stretch of the spine, up across the gap above it, and the last one stops at its tick, so the trunk ends where it forks.
const BRANCH = [
    `relative flex min-w-0 flex-col gap-1 ps-4`,
    `before:absolute before:start-0 before:top-2 before:h-px before:w-3 before:bg-line-strong`,
    `after:absolute after:start-0 after:-top-2 after:bottom-0 after:w-px after:bg-line-strong last:after:bottom-auto last:after:h-4`,
].join(` `);
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.view.add`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">
                {{ manages ? t(`sandbox.messages.add.explainer.title`) : t(`sandbox.messages.add.explainer.titleOwn`) }}
            </p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The pane's field, as it reads before anything is typed. -->
                <span class="flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-card px-2 py-1 text-2xs text-subtle">
                    <Icon name="search" class="shrink-0" />
                    <span class="truncate">{{ manages ? t(`sandbox.messages.add.search`) : t(`sandbox.messages.add.searchOwn`) }}</span>
                </span>

                <!-- The trunk down from the field, and a branch per way in. -->
                <div class="ms-2.5 flex flex-col gap-2">
                    <div :class="BRANCH">
                        <span :class="LANE">{{ t(`sandbox.messages.add.explainer.own`) }}</span>
                        <span class="flex flex-wrap items-center gap-1">
                            <span :class="BOX">
                                <span class="flex -space-x-1"><Avatar v-for="face in OWN" :key="face" :size="14" :src="face" :ring="1" /></span>
                                {{ t(`sandbox.messages.add.explainer.signedIn`) }}
                            </span>
                            <Icon name="arrow-right" :class="ARROW" />
                            <span :class="BOX_GOOD"><Icon name="bolt" />{{ t(`sandbox.messages.add.explainer.atOnce`) }}</span>
                        </span>
                    </div>
                    <div v-if="manages" :class="BRANCH">
                        <span :class="LANE">{{ t(`sandbox.messages.add.explainer.others`) }}</span>
                        <!-- Either way in converges on the request; under it, the wait the own branch never has. -->
                        <span class="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center justify-items-start gap-x-1 gap-y-1">
                            <!-- An address, which no language translates, or a pick from the directory. -->
                            <span class="flex flex-col gap-0.5">
                                <span :class="BOX" class="font-mono">ada.example</span>
                                <span :class="BOX">
                                    <Icon name="search" />
                                    {{ t(`sandbox.messages.add.explainer.directory`) }}
                                </span>
                            </span>
                            <Icon name="arrow-right" :class="ARROW" />
                            <span :class="BOX">
                                <Icon name="envelope" />
                                {{ t(`sandbox.messages.add.explainer.request`) }}
                            </span>
                            <!-- The wait starts under the arrow, for room; a narrow card wraps Talk with its arrow. -->
                            <span class="col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-1">
                                <Icon name="clock" class="shrink-0 text-2xs text-subtle" />
                                <span :class="BOX">
                                    <Icon name="check" />
                                    {{ t(`sandbox.messages.add.explainer.accept`) }}
                                </span>
                                <span class="flex items-center gap-1">
                                    <Icon name="arrow-right" :class="ARROW" />
                                    <span :class="BOX_GOOD">
                                        <Icon name="comments" />
                                        {{ t(`sandbox.messages.add.explainer.talk`) }}
                                    </span>
                                </span>
                            </span>
                        </span>
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
