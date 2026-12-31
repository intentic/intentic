import type { InboxFinding } from "@intentic/extension-api";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import { NO_ATTENTION } from "../../models/agent-status/agentStatus-lanes";
import { registerInboxSource } from "./inboxSources";

// What the shell tells the Agents tile of the findings: a number that reaches nought while a package bump waits, or nobody
// reads it (2026-12-31, the owner).

const isGuest = ref(false);
jest.doMock(`../../client/sandbox/useTier`, () => ({ useTier: () => ({ isGuest }) }));
jest.doMock(`../../models/fleet/batches/useFindings`, () => ({ useFindings: () => ({ findings: ref(undefined) }) }));
const { trackFindings } = await import("./useOwedFindings");
const { findingsStanding } = await import("../../models/fleet/board/asksStanding");
const { registry } = await import("../../models/fleet/useAgents-registry");

const finding = (id: string, severity: InboxFinding["severity"]): InboxFinding => ({ id, facet: `forge`, title: id, move: `you`, severity });

it(`counts what cannot wait, none of what can, and nothing for a guest`, async () => {
    const found = shallowRef<readonly InboxFinding[]>([finding(`bump`, `info`), finding(`report`, `info`)]);
    const handle = registerInboxSource(`forge`, { view: `forge-inbox`, findings: () => found.value, open: () => undefined });
    const effects = effectScope();
    effects.run(trackFindings);
    try {
        expect(findingsStanding.value).toBe(0);
        found.value = [...found.value, finding(`main`, `danger`), finding(`checks`, `warning`)];
        await nextTick();
        expect(findingsStanding.value).toBe(2);
        isGuest.value = true;
        await nextTick();
        expect(findingsStanding.value).toBe(0);
    } finally {
        effects.stop();
        handle.dispose();
        isGuest.value = false;
    }
});

// Its source reads once a minute; the count, and the card beside it, go by the roster (inboxRows.ts).
it(`lets go of one as its agent starts, its source not read again`, async () => {
    const handle = registerInboxSource(`deployments`, { view: `deployments`, findings: () => [{ ...finding(`deploy`, `danger`), startsAs: `deploy-fix-web` }], open: () => undefined });
    const effects = effectScope();
    effects.run(trackFindings);
    try {
        expect(findingsStanding.value).toBe(1);
        registry.value = [{ id: `deploy-fix-web`, status: `running`, provider: `claude`, harness: `native`, updatedAt: 1, attention: NO_ATTENTION }];
        await nextTick();
        expect(findingsStanding.value).toBe(0);
    } finally {
        effects.stop();
        handle.dispose();
        registry.value = [];
    }
});
