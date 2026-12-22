import type { TranscriptAgentWords } from "@intentic/sandbox-contract/events/transcript";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { senderContact } from "./senderContact";

// SAFETY: only the fields a sender is matched by; the rest of a contact plays no part in it.
const contact = (id: string, fields: Partial<S2sContact>): S2sContact => ({ id, scope: { kind: `sandbox` }, notices: [], ...fields }) as unknown as S2sContact;
const words = (title: string, sandbox: Omit<NonNullable<TranscriptAgentWords["sandbox"]>, "sent">): TranscriptAgentWords => ({
    kind: `peer`,
    from: sandbox.address ?? title,
    title,
    sandbox: { sent: `followUp`, ...sandbox },
    sent: ``,
});

describe(`senderContact`, () => {
    const lab = contact(`c-lab`, { name: `lab`, address: `lab.example.com` });
    const ada = contact(`c-ada`, { name: `laptop`, address: `ada.example.com`, scope: { kind: `person`, person: `ada@example.com` } as S2sContact["scope"] });
    const bo = contact(`c-bo`, { name: `laptop`, address: `bo.example.com`, scope: { kind: `person`, person: `bo@example.com` } as S2sContact["scope"] });

    it(`finds a contact by the address its words name, whatever it is called here by now`, () => {
        expect(senderContact([ada, lab], words(`research-desk`, { address: `lab.example.com` }))).toBe(lab);
        // A name anybody may go by does not stand in for an address that is nobody's here.
        expect(senderContact([ada, lab], words(`lab`, { address: `other.example.com` }))).toBeUndefined();
    });

    it(`finds a contact by an address it had before its sandbox moved, unless another contact is there now`, () => {
        const moved = contact(`c-moved`, { name: `desk`, address: `new.example.com`, notices: [{ kind: `moved`, at: 1, from: `old.example.com`, to: `new.example.com`, seen: true }] });
        expect(senderContact([lab, moved], words(`desk`, { address: `old.example.com` }))).toBe(moved);
        const next = contact(`c-next`, { name: `other`, address: `old.example.com` });
        expect(senderContact([moved, next], words(`desk`, { address: `old.example.com` }))).toBe(next);
    });

    it(`tells two people's sandboxes of one name apart by the person they were reached as`, () => {
        expect(senderContact([ada, bo], words(`laptop`, { person: `bo@example.com` }))).toBe(bo);
        expect(senderContact([ada, bo], words(`laptop`, { person: `cy@example.com` }))).toBeUndefined();
    });
});
