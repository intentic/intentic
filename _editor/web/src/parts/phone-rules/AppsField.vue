<!-- Which apps a rule or a watch is about: some, or all but some, picked by name; one the list does not hold is typed as its package. -->
<script setup lang="ts">
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { PickOption, PickSection } from "../../components/pick/multiPick";
import MultiPick from "../../components/pick/MultiPick.vue";
import { appNames, COMMON_PHONE_APPS, type PhoneApp, typedPackage } from "../../models/phone-rules/phoneApps";

const t = useT();

const { told = [] } = defineProps<{
    /** The apps the phone has named, which are offered first; none for a rule written for every phone. */
    told?: readonly PhoneApp[];
}>();

const choice = defineModel<"only" | "except">("choice", { required: true });
const apps = defineModel<readonly string[]>("apps", { required: true });

const CHOICES = computed(() => [
    { label: t(`phoneRules.apps.these`), value: `only` as const },
    { label: t(`phoneRules.apps.allBut`), value: `except` as const },
]);

const sections = computed<readonly PickSection[]>(() => {
    const nameOf = appNames(told);
    const listed = new Set(told.map((app) => app.package));
    const common = COMMON_PHONE_APPS.filter((app) => !listed.has(app.package));
    for (const app of common) {
        listed.add(app.package);
    }
    // One picked by its package, or on a phone that has since stopped naming it, stays in the list to be taken off it.
    const others = apps.value.filter((name) => !listed.has(name)).map((name) => ({ package: name, label: nameOf(name) }));
    const entries = [...others, ...told, ...common].map((app): PickOption => ({
        value: app.package,
        label: app.label,
        mono: app.label === app.package,
    }));
    return [{ key: `apps`, entries }];
});

const typed = (query: string): PickOption | undefined => {
    const name = typedPackage(query);
    return name === undefined ? undefined : { value: name, label: name, mono: true };
};
</script>

<template>
    <div class="flex min-w-0 flex-1 basis-64 flex-col gap-2.5">
        <SegmentedControl v-model="choice" class="self-start" :options="CHOICES" :aria-label="t(`phoneRules.editor.apps`)" />
        <MultiPick
            :sections="sections"
            :picked="apps"
            :inline-limit="0"
            :typed="typed"
            :search-label="t(`phoneRules.apps.find`)"
            :aria-label="t(`phoneRules.editor.apps`)"
            @change="(next) => (apps = next)"
        />
    </div>
</template>
