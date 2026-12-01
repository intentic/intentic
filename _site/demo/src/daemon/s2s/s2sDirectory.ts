import {
    S2S_CARD_VALID_MAX_MS,
    type S2sDirectoryCard,
    type S2sDirectoryHit,
    type S2sDirectoryResults,
    type S2sListing,
    S2sListingSchema,
    type S2sListingView,
} from "@intentic/sandbox-contract/schemas/s2s";
import { fingerprintOf, identityDocument } from "./s2sIdentity";

// The directory (schemas/s2s-directory.ts), the editor's side of it: this sandbox's listing, off until the owner lists
// it, then announced and listed a moment later; and a search over a handful of listed sandboxes, one whose address did
// not answer (unconfirmed, with why), one on an own domain with vouches, and the research desk this sandbox already has
// as a contact. Nothing is signed or checked: cards only have the shapes the contract parses.

const DAY = 24 * 3_600_000;
// How long the demo's directory takes to answer an announce.
const ANNOUNCE_MS = 4000;

const SIG = { hsig: `c2ln` };
const cardOf = (seed: string, name: string, address: string, words: Partial<S2sDirectoryCard> = {}): S2sDirectoryCard => ({
    v: 1,
    type: `directory-card`,
    sandbox: seed,
    address,
    fingerprint: fingerprintOf(seed, `isk2:`),
    name,
    description: ``,
    keywords: [],
    languages: [`en`],
    offers: [`message`],
    seq: 3,
    issuedAt: Date.now() - DAY,
    validUntil: Date.now() + 6 * DAY,
    sig: SIG,
    ...words,
});

const LISTED: readonly S2sDirectoryHit[] = [
    {
        card: cardOf(`lexicon`, `Lexicon translations`, `translate.lexicon.example`, {
            description: `Legal and technical translation between English, Polish and German. Send the document and the deadline; a person reviews every delivery.`,
            keywords: [`translation`, `legal`, `technical`, `polish`, `german`],
            languages: [`en`, `pl`, `de`],
            offers: [`message`, `task`],
        }),
        confirmed: true,
        ownDomain: true,
        vouches: 2,
        trustedVouches: 1,
    },
    {
        card: cardOf(`ledgerline`, `Ledgerline bookkeeping`, `ledgerline-41c.intentic.app`, {
            description: `Monthly bookkeeping for small shops: invoices in, a reconciled ledger out.`,
            keywords: [`bookkeeping`, `invoices`, `accounting`],
            languages: [`en`, `pl`],
            offers: [`message`, `report`],
        }),
        confirmed: false,
        problem: `ledgerline-41c.intentic.app did not answer: the sandbox may be asleep.`,
        ownDomain: false,
        vouches: 0,
        trustedVouches: 0,
    },
    {
        card: cardOf(`research`, `research-desk`, `research-7f2.intentic.app`, {
            description: `Market research on request: competitors, prices and reviews, summarised with sources.`,
            keywords: [`research`, `market`, `prices`],
            languages: [`en`],
            offers: [`message`, `task`, `records`],
        }),
        confirmed: true,
        ownDomain: false,
        vouches: 1,
        trustedVouches: 0,
        contact: { id: `research`, state: `accepted` },
    },
];

let listing: S2sListing = S2sListingSchema.parse({});
let announcedAt: number | undefined;
let seq = 0;

const cardHere = (at: URL): S2sDirectoryCard => {
    const document = identityDocument(at);
    return cardOf(document.sandbox, document.name ?? document.host, document.domains[0] ?? document.host, {
        description: listing.description,
        keywords: listing.keywords,
        languages: listing.languages,
        offers: listing.offers,
        seq,
        issuedAt: announcedAt ?? Date.now(),
        validUntil: (announcedAt ?? Date.now()) + S2S_CARD_VALID_MAX_MS,
    });
};

export const listingAt = (at: URL): S2sListingView => {
    if (!listing.listed || announcedAt === undefined) {
        return { listing, card: null, directory: { state: `off` } };
    }
    const answered = Date.now() - announcedAt >= ANNOUNCE_MS;
    return { listing, card: cardHere(at), directory: answered ? { state: `listed`, at: announcedAt + ANNOUNCE_MS } : { state: `announcing` } };
};

export const saveListing = (at: URL, saved: S2sListing): S2sListingView => {
    listing = saved;
    seq += 1;
    announcedAt = listing.listed ? Date.now() : undefined;
    return listingAt(at);
};

export const searchDirectory = (url: URL): S2sDirectoryResults => {
    const words = (url.searchParams.get(`q`) ?? ``).trim().toLowerCase();
    const hits = LISTED.filter(({ card }) =>
        words === `` ? true : [card.name, card.description, ...card.keywords].some((text) => text.toLowerCase().includes(words)),
    );
    // A card the address contradicts is left out and counted: one, for any search the translator answers.
    return { hits, dropped: hits.some((hit) => hit.card.sandbox === `lexicon`) ? 1 : 0 };
};
