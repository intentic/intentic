import type { GroupSamples } from "./context.ts";

export const arrivalsSamples: GroupSamples<`arrivals`> = () => ({
    hosts: undefined,
    scan: { host: `ada-pc::wsl:archlinux` },
    apply: { token: `smoke`, items: [`bundle:files`], includeSecrets: false },
    keys: undefined,
    applyKeys: { ids: [`key-3f9a2c41d07e8b55`] },
    abandon: undefined,
});
