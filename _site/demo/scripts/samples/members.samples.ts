import type { GroupSamples } from "./context.ts";

export const membersSamples: GroupSamples<`members`> = () => ({
    list: undefined,
    grant: { email: `rin@acme.dev`, tier: `viewer` },
    revoke: { email: `rin@acme.dev` },
    leave: undefined,
    self: undefined,
    ask: { want: `maintainer`, place: `Secrets` },
    requests: undefined,
    dismissRequest: { email: `jo@acme.dev` },
});
