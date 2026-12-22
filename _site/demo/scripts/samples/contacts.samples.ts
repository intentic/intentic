import type { GroupSamples } from "./context.ts";

export const contactsSamples: GroupSamples<`contacts`> = ({ s2s }) => {
    // Another sandbox of the owner's, by the document its own daemon would serve.
    const document = s2s.identityDocument(new URL(`https://${s2s.LAPTOP_HOST}`));
    return {
        list: undefined,
        add: { address: `smoke.example` },
        change: { id: `research`, name: `research` },
        accept: { id: `northwind` },
        block: { id: `pricing` },
        trustKey: { id: `billing`, fingerprint: s2s.fingerprintOf(`billing#unproven`) },
        pair: { document, scope: `person` },
        paired: { answer: { contact: `smoke`, document, grants: {} }, scope: `person` },
        tasks: undefined,
        decideTask: { id: `research`, request: `rq-churn-cohorts`, approve: true },
        remove: { id: `relay` },
    };
};
