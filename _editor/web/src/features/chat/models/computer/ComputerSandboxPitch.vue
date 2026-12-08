<script setup lang="ts">
import { Button, Icon, RoleFace, tonePlate, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { inject } from "vue";
import { SANDBOX_PITCH } from "./sandboxPitch";

/* WHY A SANDBOX, SAID FROM THE CHIP THAT SAYS THERE IS NONE (ChatComputerBadge.vue, 2026-12-08). The owner asked for it
   very short and drawn rather than told, ending on one gold press: an agent here reaches the reader's whole computer; a
   sandbox is one agent's home, one per project, which keeps the work safe and in order. The picture is the sentence:
   This computer in the warning ink on one side, three sandboxes on the other, each holding one of the faces Home's first
   run draws working inside a sandbox (HomeNoSandboxFigure.vue), under a project name that is an example. The press is
   the rail's own Add sandbox, handed in by the window (sandboxPitch.ts): made in this window, or the sign-in first while
   nobody is signed in. Gold (`tier="loud" gilded`), the kit's one press that moves the workspace up a level. Drawn only
   where a window hands that press in (ChatComputerBadge.vue). */

const emit = defineEmits<{ done: [] }>();
const t = useT();
const host = inject(SANDBOX_PITCH);

// Example projects, each a home for one agent; the faces are the first run's.
const HOMES = [
    { role: { id: `welcome-coder` }, name: `shop` },
    { role: { id: `welcome-researcher` }, name: `blog` },
    { role: { id: `welcome-writer` }, name: `taxes` },
] as const;

const create = (): void => {
    emit(`done`);
    host?.add();
};
</script>

<template>
    <div class="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-4 p-4 text-left" role="dialog" :aria-label="t(`chat.computer.home.title`)" data-computer-pitch>
        <figure class="m-0 flex items-start justify-between gap-2" :aria-label="t(`chat.computer.home.figure`)">
            <span class="flex flex-col items-center gap-1.5">
                <span class="relative grid size-12 place-items-center rounded-xl border text-warning" :class="toneTint(`warning`, `soft`)">
                    <Icon name="desktop" class="text-xl" aria-hidden="true" />
                    <span class="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full shadow-sm" :class="tonePlate(`warning`)">
                        <Icon name="exclamation-triangle" class="text-2xs" aria-hidden="true" />
                    </span>
                </span>
                <span class="text-2xs text-muted">{{ t(`chat.computer.home.everything`) }}</span>
            </span>
            <span class="grid h-12 shrink-0 place-items-center text-xs text-subtle" aria-hidden="true"><Icon name="arrow-right" /></span>
            <span v-for="home in HOMES" :key="home.name" class="flex flex-col items-center gap-1.5">
                <span class="grid size-12 place-items-center rounded-xl border border-line-strong bg-canvas/60 shadow-sm">
                    <RoleFace :role="home.role" :size="30" aria-hidden="true" />
                </span>
                <span class="text-2xs text-muted">{{ t(`chat.computer.home.examples.${home.name}`) }}</span>
            </span>
        </figure>
        <div class="flex flex-col gap-1">
            <p class="text-sm font-semibold text-content">{{ t(`chat.computer.home.title`) }}</p>
            <p class="text-xs leading-relaxed text-muted">{{ t(`chat.computer.home.line`) }}</p>
        </div>
        <Button
            tier="loud"
            gilded
            class="w-full"
            :label="host?.hasSandboxes.value === true ? t(`chat.computer.home.createAnother`) : t(`chat.computer.home.create`)"
            data-computer-pitch-create
            @click="create"
        >
            <template #icon><Icon name="box-plus" aria-hidden="true" /></template>
        </Button>
    </div>
</template>
