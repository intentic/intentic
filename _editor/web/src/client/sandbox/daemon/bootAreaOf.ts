import type { BootArea } from "@intentic/sandbox-contract/protocol/boot-areas";
import { computed } from "vue";
import { contractModule } from "./contract";

// Which area of a daemon's boot answers a read (sandbox-contract RouteMeta `area`), so a read is held for that one and
// not for the whole boot. A read of a route that names none waits for all of it, and so does every read until the
// contract has loaded (contract.ts).
const areas = computed(
    () => new Map((contractModule.value?.SANDBOX_ROUTES ?? []).flatMap(({ name, meta }) => (meta.area === undefined ? [] : [[name, meta.area] as const]))),
);

// One conversation's or branch's copy of a file is there once the conversations are, whatever area its route names; the
// daemon holds such a read for both.
const namesCopy = (input: unknown): boolean =>
    typeof input === `object` && input !== null && [`agent`, `branch`].some((part) => (input as Readonly<Record<string, unknown>>)[part] !== undefined);

/** The areas a cached read waits for, by its key: the route's name, then its input (lib/queryKeys.ts). Empty is the whole boot. */
export const bootAreasOf = (key: readonly unknown[]): readonly BootArea[] => {
    const area = areas.value.get(String(key[0]));
    if (area === undefined) {
        return [];
    }
    return namesCopy(key[1]) ? [area, `agents`] : [area];
};
