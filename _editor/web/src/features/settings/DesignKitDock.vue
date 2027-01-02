<!-- The design kit's dock over the composer: the one line it draws and the icons that switch it, then its lines in every tone, at a desktop pane's width and a phone's. -->
<script setup lang="ts">
import { Button, SectionHeader, SegmentedControl, ui } from "@intentic/ui";
import { ref } from "vue";
import ChatDock from "../chat/dock/ChatDock.vue";
import ChatDockDismiss from "../chat/dock/ChatDockDismiss.vue";
import ChatDockRow from "../chat/dock/ChatDockRow.vue";
import DesignKitDockSeats from "./DesignKitDockSeats.vue";

// The chat's footer shows ONE line however much waits there (ChatDockLine): the glyph says whose move it is in its colour,
// the words read first, the bright press stands last, and every other line is an icon at its end. First the working dock
// over a box, then every tone alone. Drawn here from the same components the chat draws, with made-up words.
const WIDTHS = [
    { key: `wide`, label: `Pane`, frame: `w-full max-w-2xl` },
    { key: `phone`, label: `Phone`, frame: `w-full max-w-90` },
] as const;

// The pick-up card's two questions (TurnBreakQuestion, HandoffQuestion): a quiet word, then glyph-led pills on its line,
// drawn the way those draw them. The alignment audit (_tools/e2e/alignment) reads them here: the word and the pills' words
// share a baseline, and each glyph sits on its label's capitals (the pills once stood 2px above the word, 2026-12-17).
const NEXT = [
    { label: `Wait for me`, value: `wait`, icon: `pause` },
    { label: `Send again`, value: `send`, icon: `clock`, detail: `at reset`, menu: true },
] as const;
const HANDOFF = [
    { label: `Carry everything`, value: `carry`, icon: `history` },
    { label: `Summary`, value: `summary`, icon: `align-left` },
] as const;
const next = ref<string>(`send`);
const handoff = ref<string>(`summary`);
</script>

<template>
    <section class="flex flex-col gap-4">
        <SectionHeader label="Dock over the composer" :heading="2" />
        <p class="text-xs text-muted">
            One line at a time, joined to the message box; the icons switch it. Warm: the agent waits on you, or the box is in a mode. Green: done.
            The bright press is last.
        </p>
        <div class="flex flex-wrap items-start gap-6">
            <div v-for="width in WIDTHS" :key="width.key" class="flex flex-col gap-4 @container" :class="width.frame">
                <span class="text-3xs text-subtle uppercase">{{ width.label }}</span>
                <DesignKitDockSeats :name="width.key" />
                <ChatDock>
                    <ChatDockRow icon="list-check" tone="ask" kind="Plan" title="Add Stripe checkout" opens="Show in chat">
                        <template #actions>
                            <Button size="small" thumb tier="boring">Keep planning</Button>
                            <Button size="small" thumb tier="accent"><Icon name="check" />Approve</Button>
                        </template>
                    </ChatDockRow>
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="check" tone="done" title="Landed">
                        <template #meta>22 files</template>
                        <template #detail
                            ><p class="truncate font-mono">feat(agent): add moveHere to bring runner conversations to this sandbox</p></template
                        >
                        <template #actions>
                            <Button size="small" thumb tier="boring">Changes</Button>
                            <Button size="small" thumb tier="accent" tone="success"><Icon name="check" />Commit</Button>
                        </template>
                    </ChatDockRow>
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="git-branch" tone="done" title="Ready to apply">
                        <template #meta><span>9 files</span><span class="text-success">+210</span><span class="text-danger">−14</span></template>
                        <template #actions>
                            <Button size="small" thumb tier="boring">Review</Button>
                            <Button size="small" thumb tier="accent" tone="success"><Icon name="check" />Land</Button>
                        </template>
                    </ChatDockRow>
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="desktop" title="Busy · CPU full" prose :data-dock-fit-example="width.key">
                        <template #actions>
                            <Button size="small" thumb tier="accent">Start on radarsu-worker</Button>
                        </template>
                        <template #tail><ChatDockDismiss label="Not now" /></template>
                    </ChatDockRow>
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="clock" title="Stopped at your account's limit. It opens again at 14:00, in 2 hours." prose>
                        <template #actions>
                            <Button size="small" thumb tier="quiet">Try now</Button>
                        </template>
                        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span class="shrink-0 text-subtle">Next</span>
                            <SegmentedControl v-model="next" :options="NEXT" size="xs" :wrap="true" aria-label="Next" class="shrink-0" />
                        </div>
                        <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span class="shrink-0 text-subtle">Hand-off</span>
                            <SegmentedControl v-model="handoff" :options="HANDOFF" size="xs" :wrap="true" aria-label="Hand-off" class="shrink-0" />
                        </div>
                    </ChatDockRow>
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="pencil" tone="on" title="Editing this message" prose>
                        <template #detail>It is replaced when you send.</template>
                        <template #actions>
                            <Button size="small" thumb tier="quiet">Cancel</Button>
                            <Button size="small" thumb tier="boring">Keep both instead</Button>
                        </template>
                    </ChatDockRow>
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="clock" title="Including extensions and everything">
                        <template #detail>Goes when this turn ends</template>
                        <template #tail>
                            <button type="button" :class="ui.iconButton({ size: `sm` })" aria-label="Edit">
                                <Icon name="pencil" class="text-2xs" />
                            </button>
                        </template>
                    </ChatDockRow>
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="spinner" spin tone="busy" title="Landing" />
                </ChatDock>
                <ChatDock>
                    <ChatDockRow icon="exclamation-triangle" tone="warning" title="Push refused">
                        <template #meta>2 commits to push</template>
                        <template #actions>
                            <Button size="small" thumb tier="boring">See why</Button>
                            <Button size="small" thumb tier="accent" tone="success"><Icon name="arrow-up" />Push</Button>
                        </template>
                    </ChatDockRow>
                </ChatDock>
            </div>
        </div>
    </section>
</template>
