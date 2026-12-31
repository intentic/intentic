import type { InboxFinding } from "@intentic/extension-api";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import { registerInboxSource } from "./inboxSources";

// What the shell tells the Agents tile of the findings: a number that reaches nought while a package bump waits, or nobody
// reads it (2026-12-31, the owner).

const isGuest = ref(false);
jest.doMock(`../../client/sandbox/useTier`, () => ({ useTier: () => ({ isGuest }) }));
jest.doMock(`../../models/fleet/batches/useFindings`, () => ({ useFindings: () => ({ findings: ref(undefined) }) }));
const { trackFindings } = await import("./useOwedFindings");
const { findingsStanding } = await import("../../models/fleet/board/asksStanding");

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
    }
});
