import { computed } from "vue";
import type { PickerOption } from "@intentic/extension-ui";
import { profilesQuery, servicesQuery } from "../firstReads";
import { host } from "../host";
import { t } from "../i18n.js";
import { sharedRead } from "../sharedRead";
import { serviceSummary } from "./serviceSummary";

// Shared by the page with its rows (sharedRead.ts).
export const { share: shareServices, use: useServices } = sharedRead(`services`, () => {
    const { query } = host().sandbox.query(servicesQuery());
    const { query: profiles } = host().sandbox.query(profilesQuery());
    const services = computed(() => query.data.value?.services ?? []);
    const available = computed(() => services.value.length > 0);
    const label = (id: string): string => services.value.find((service) => service.id === id)?.label ?? id;
    const summary = (id: string): string => {
        const service = services.value.find((entry) => entry.id === id);
        return service === undefined ? t(`service.unavailable`, { id }) : serviceSummary(service, profiles.data.value?.profiles ?? []);
    };
    const options = (selected: string, inherit = false): readonly PickerOption[] => [
        { value: ``, label: inherit ? t(`service.inherit`) : t(`service.owner`) },
        ...services.value.map((service) => ({ value: service.id, label: service.label ?? service.id, description: summary(service.id) })),
        ...(selected !== `` && !services.value.some((service) => service.id === selected) ? [{ value: selected, label: selected, description: summary(selected), disabled: true }] : []),
    ];
    return { available, label, summary, options };
});
