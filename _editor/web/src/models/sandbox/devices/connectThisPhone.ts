import { phonePairingLink } from "@intentic/sandbox-contract/protocol/doors/phone-links";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { idFromName } from "../../../lib/idFromName";

// CONNECTING THE PHONE THE PAGE IS ON, in one press (features/phones/ConnectThisPhone.vue): the card it is reached by is
// made if there is none, a one-time pairing minted for it, and its link followed, which the app catches and asks about
// on the phone's own screen. The Connections page does the same in steps, for a phone somebody else is holding.

/** The Android tile's own answers (_extensions/phones/intentic-extension.json); every switch is left as the schema has it. */
const PLATFORM = `android`;

type Card = Pick<CapabilitySummary, `id` | `kind`>;

/**
 * The card to pair: one of this name nobody has paired yet, which is what a press that was left on the phone's question
 * leaves behind, else a new one under the first free id.
 */
export const cardFor = (name: string, cards: readonly Card[], paired: (id: string) => boolean): { readonly id: string; readonly fresh: boolean } => {
    const taken = cards.map((card) => card.id);
    const wanted = idFromName(name, [], `phone`);
    const waiting = cards.find((card) => card.id === wanted && card.kind === `phone` && !paired(card.id));
    return waiting === undefined ? { id: idFromName(name, taken, `phone`), fresh: true } : { id: waiting.id, fresh: false };
};

export interface ConnectSteps {
    readonly cards: readonly Card[];
    readonly paired: (id: string) => boolean;
    readonly add: (input: { readonly id: string; readonly kind: `phone`; readonly config: Record<string, string> }) => Promise<void>;
    /** Mints the one-time pairing: its token, or undefined where the sandbox refused, which the caller says. */
    readonly pair: (id: string) => Promise<string | undefined>;
    readonly sandboxUrl: string;
}

/** The card's id and the link that pairs this phone with it; the link is absent where no pairing was minted. */
export const connectThisPhone = async (name: string, { cards, paired, add, pair, sandboxUrl }: ConnectSteps): Promise<{ readonly id: string; readonly link?: string }> => {
    const { id, fresh } = cardFor(name, cards, paired);
    if (fresh) {
        await add({ id, kind: `phone`, config: { platform: PLATFORM } });
    }
    const token = await pair(id);
    return token === undefined ? { id } : { id, link: phonePairingLink({ url: sandboxUrl, token }) };
};
