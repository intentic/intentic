<script setup lang="ts">
import { Avatar, Icon, InfoHint, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { sandboxFace } from "../../../../models/messages/sandboxFace";
import { GRANT_ICONS } from "../../../../models/messages/grantWords";

// The (i) beside "Profile": what a stranger's search shows of this sandbox, drawn as the directory card itself
// (DirectoryCardBody's parts: face, name, address, then the words, the tags and the offers), split by a bracket into the
// half the identity fixes (name and address, ProfileCard's hero) and the half the owner writes (the listing's words).
// The listing's words are kept while unlisted (useListingPatch saves them either way), the one line under the figure.

const t = useT();

// A sample, labelled as one on the card: its face drawn from a made-up key, as every sandbox's is from its own.
const face = sandboxFace(`sample:profile-explainer`);
const name = computed(() => t(`sandbox.messages.profile.explainer.sampleName`));
const OFFERS = [GRANT_ICONS.message, GRANT_ICONS.task] as const;

// One half of the card, and the bracket that names it.
const HALF = `min-w-0 border-x border-line bg-card p-2`;
const BRACKET = `my-1 w-1.5 shrink-0 self-stretch rounded-r-sm border-y border-r`;
const MARK = `flex min-w-0 items-center gap-1 text-2xs leading-tight`;
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.profile.about`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.messages.profile.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <div class="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-x-2">
                    <!-- The identity's half: what no one edits here, since a contact adds the sandbox by it. -->
                    <div :class="HALF" class="flex items-center gap-2 rounded-t-lg border-t">
                        <Avatar :size="28" :name :src="face" class="shrink-0" />
                        <span class="flex min-w-0 flex-col">
                            <span class="truncate text-xs font-medium text-content">{{ name }}</span>
                            <!-- An address, which no language translates. -->
                            <span class="truncate font-mono text-2xs text-muted">ada.example</span>
                        </span>
                    </div>
                    <div class="flex min-w-0 items-stretch gap-1.5">
                        <span :class="BRACKET" class="border-line-strong" />
                        <span :class="MARK" class="text-subtle">
                            <Icon name="lock" class="shrink-0" />{{ t(`sandbox.messages.profile.explainer.its`) }}
                        </span>
                    </div>

                    <!-- The listing's half: about, keywords and languages, what a stranger may be granted. -->
                    <div :class="HALF" class="flex flex-col gap-1.5 rounded-b-lg border-b border-t border-t-line-subtle">
                        <span class="line-clamp-2 text-2xs leading-snug text-content">{{ t(`sandbox.messages.profile.explainer.sampleAbout`) }}</span>
                        <span class="flex flex-wrap items-center gap-1">
                            <span class="rounded-full bg-line-subtle px-1.5 text-[0.625rem] leading-4 text-content">{{
                                t(`sandbox.messages.profile.explainer.keyword`)
                            }}</span>
                            <!-- Language tags, as the card prints them. -->
                            <span class="rounded-full border border-line-subtle px-1.5 font-mono text-[0.625rem] uppercase leading-4 text-muted">
                                en
                            </span>
                            <span class="rounded-full border border-line-subtle px-1.5 font-mono text-[0.625rem] uppercase leading-4 text-muted">
                                pl
                            </span>
                            <span class="ms-auto flex items-center gap-1 text-muted">
                                <Icon v-for="offer in OFFERS" :key="offer" :name="offer" class="text-2xs" />
                            </span>
                        </span>
                    </div>
                    <div class="flex min-w-0 items-stretch gap-1.5">
                        <span :class="BRACKET" class="border-primary-fill" />
                        <span :class="[MARK, toneInk(`primary`)]">
                            <Icon name="pencil" class="shrink-0" />{{ t(`sandbox.messages.profile.explainer.yours`) }}
                        </span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.messages.profile.explainer.sample`) }}</figcaption>
            </figure>

            <!-- Unlisting hides the card, never the words: they are written here either way. -->
            <p class="m-0 flex items-center gap-2 text-muted">
                <Icon name="eye-slash" class="shrink-0 text-subtle" />{{ t(`sandbox.messages.profile.explainer.kept`) }}
            </p>
        </div>
    </InfoHint>
</template>
