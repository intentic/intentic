import type { GroupSamples } from "./context.ts";

// A vouch is added by the id of the message it came in, minted with the threads, so that is only ever refused
// (smoke-daemon.ts).
export const identitySamples: GroupSamples<`identity`> = ({ now }) => ({
    view: undefined,
    addDomain: { domain: `smoke.example` },
    checkDomain: { domain: `smoke.example` },
    removeDomain: { domain: `smoke.example` },
    rotate: undefined,
    mintRecovery: undefined,
    recover: { secret: `isrs1.${`a`.repeat(43)}` },
    attestations: undefined,
    acceptAttestation: { message: `01900000-0000-7000-8000-000000000000` },
    removeAttestation: { id: `partnerlapsed0vouch000000b` },
    askAttestation: { contact: `research` },
    issueAttestation: { contact: `research`, claims: { kind: `organisation` }, validUntil: now + 86_400_000 },
});
