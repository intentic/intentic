<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import { useT } from "@intentic/ui/i18n";
import { describeError, type ReportFields, reportClient } from "../app/clientDiagnostics";
import ViewBoundary from "../components/crash/ViewBoundary.vue";
import { extensionStatuses } from "../workbench/views/extensionStatuses";
import { registeredViews } from "../workbench/views/registry";

const t = useT();

/* An extension's view in the boundary every view is drawn in, which says whose code it was. */

// `extensionId` is the extension's id from a side view or document, and a view's own id from a rail or directory view.
const { extensionId } = defineProps<{ extensionId: string }>();

// The card shows only to whoever is looking; the report is what a later reader has. It names which code the failing view
// ran, not only the id (the owner of a view id, then what the loader recorded running for that extension), and the
// failing component's own name (an SFC's file name when it declares none), which a bundled extension's stack often
// cannot give.
const report = (error: unknown, instance: ComponentPublicInstance | null, info: string): void => {
    const { message, fields } = describeError(error);
    const owner = registeredViews().find((entry) => entry.registration.id === extensionId)?.owner ?? extensionId;
    const detail: ReportFields = { ...fields, extensionId: owner, view: extensionId, info };
    const status = extensionStatuses.value.find((entry) => entry.extensionId === owner || entry.id === owner);
    if (status !== undefined) {
        detail[`loadState`] = status.state;
        detail[`revision`] = status.revision ?? `none`;
        detail[`bundle`] = status.bundle ?? `none`;
    }
    const component = instance?.$options.name ?? instance?.$options.__name;
    if (component !== undefined) {
        detail[`component`] = component;
    }
    reportClient(`extension.viewError`, message, { fields: detail });
};
</script>

<template>
    <ViewBoundary :title="t(`views.extensionErrorBoundary.extensionCrashedRenderingView`, { extensionId })" :report="report"><slot /></ViewBoundary>
</template>
