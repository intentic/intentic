<script setup lang="ts">
import { Button, FACE_SIZES, RoleFace, SectionHeader, ui, type RoleLike } from "@intentic/ui";
import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { computed, ref, useTemplateRef } from "vue";
import { saveBlob } from "../../lib/files/saveBlob";
import { roleSlug } from "../../models/sandbox/roles/roleRules";

const samples = [
    { id: FULL_ACCESS_ROLE, label: "All accounts" },
    { id: NO_ACCOUNTS_ROLE, label: "No accounts" },
    { id: "ux-expert", label: "UX Expert" },
    { id: "project-intentic", label: "intentic" },
    { id: "project-extensions-intentic-saldeo", label: "intentic-saldeo" },
    { id: "marketing", label: "Marketing" },
    { id: "developer", label: "Developer" },
    { id: "researcher", label: "Researcher" },
    { id: "writer", label: "Writer" },
    { id: "nanny", label: "Nanny" },
    { id: "teacher", label: "Teacher" },
    { id: "x-studio", label: "X studio" },
    { id: "x-publish", label: "X publish" },
    { id: "planner", label: "Planner" },
    { id: "qa-engineer", label: "QA Engineer" },
] as const;

const name = ref("UX Expert");
const seed = ref("");
const automaticId = computed(() => roleSlug(name.value) || "role");
const role = computed<RoleLike>(() => ({ id: seed.value.trim() || automaticId.value, label: name.value.trim() || undefined }));
const preview = useTemplateRef<HTMLDivElement>("preview");

function choose(sample: (typeof samples)[number]): void {
    name.value = sample.label;
    seed.value = sample.id === roleSlug(sample.label) ? "" : sample.id;
}

function download(): void {
    const source = preview.value?.querySelector("svg");
    if (!source) {
        return;
    }
    // Resolve the skin's OKLab inks to sRGB for SVG readers without CSS colour mixing.
    const svg = source.cloneNode(true) as SVGSVGElement;
    svg.removeAttribute("class");
    svg.removeAttribute("style");
    const swatch = document.createElement("canvas").getContext("2d");
    const paths = svg.querySelectorAll("path");
    source.querySelectorAll("path").forEach((path, i) => {
        let fill = getComputedStyle(path).fill;
        if (swatch) {
            swatch.fillStyle = fill;
            swatch.fillRect(0, 0, 1, 1);
            const [r, g, b] = swatch.getImageData(0, 0, 1, 1).data;
            fill = `rgb(${r}, ${g}, ${b})`;
        }
        paths[i]!.setAttribute("fill", fill);
    });
    saveBlob(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }), `${roleSlug(role.value.id) || "role"}.svg`);
}
</script>

<template>
    <section id="assistants" aria-labelledby="assistants-title" class="flex w-full max-w-3xl scroll-mt-4 flex-col gap-4">
        <SectionHeader label="Role marks" :heading="2" id="assistants-title" />
        <div class="flex flex-wrap items-center gap-x-8 gap-y-4 rounded-xl bg-card px-5 py-4 shadow-sm">
            <div ref="preview"><RoleFace :role :size="96" /></div>
            <div class="flex min-w-[min(100%,12rem)] flex-1 flex-col gap-2">
                <label class="flex flex-col gap-1 text-xs text-muted">
                    Role name
                    <input v-model="name" :class="ui.input('w-full')" />
                </label>
                <label class="flex flex-col gap-1 text-xs text-muted">
                    Role ID
                    <input v-model="seed" :placeholder="automaticId" :class="ui.input('w-full')" />
                </label>
            </div>
            <div class="flex flex-col items-start gap-3">
                <div class="flex items-end gap-3" role="group" aria-label="Interface sizes">
                    <div v-for="size in FACE_SIZES" :key="size" class="flex flex-col items-center gap-1.5">
                        <RoleFace :role :size />
                        <span class="text-2xs tabular-nums text-muted">{{ size }} px</span>
                    </div>
                </div>
                <Button tier="boring" size="small" label="Download SVG" @click="download" />
            </div>
        </div>
        <div class="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-1" role="group" aria-label="Sample roles">
            <button
                v-for="sample in samples"
                :key="sample.id"
                type="button"
                :aria-label="sample.label"
                :aria-pressed="role.id === sample.id && role.label === sample.label"
                class="ui-row-select flex flex-col items-center gap-2 rounded-lg px-2 py-3"
                :class="{ 'ui-row-select-on': role.id === sample.id && role.label === sample.label }"
                @click="choose(sample)"
            >
                <RoleFace :role="sample" :size="FACE_SIZES.card" />
                <span class="text-xs text-content" data-select-title>{{ sample.label }}</span>
            </button>
        </div>
    </section>
</template>
