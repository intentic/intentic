import type { TranscriptAgentWords } from "@intentic/sandbox-contract/events/transcript";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";

/** The contact another sandbox's words in a chat came from (sandbox-words.ts): by the address they name, else by the name
 *  it goes by here and the person it was reached as. Undefined once that contact is gone. */
export const senderContact = (contacts: readonly S2sContact[], words: TranscriptAgentWords): S2sContact | undefined => {
    const { address, person } = words.sandbox ?? {};
    if (address !== undefined) {
        return contacts.find((contact) => contact.address === address || contact.host === address);
    }
    return contacts.find(
        (contact) => contact.name === words.title && (person === undefined || contact.scope.kind !== `person` || contact.scope.person === person),
    );
};
