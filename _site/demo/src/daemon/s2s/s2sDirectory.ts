import {
    S2S_CARD_VALID_MAX_MS,
    type S2sDirectoryCard,
    type S2sDirectoryHit,
    type S2sDirectoryResults,
    type S2sListing,
    S2sListingSchema,
    type S2sListingView,
} from "@intentic/sandbox-contract/schemas/s2s";
import {
    S2S_LISTING_STATEMENT_VALID_MAX_MS,
    type S2sListedOn,
    type S2sListingConsent,
    type S2sListingPlatforms,
} from "@intentic/sandbox-contract/schemas/s2s-listing";
import { refuse } from "@intentic/contract-serve";
import { DEMO_USER } from "../../world/account";
import { rowAt } from "../../world/sandboxRegistry";
import { fingerprintOf, identityDocument } from "./s2sIdentity";

// The directory (schemas/s2s-directory.ts), the editor's side of it: this sandbox's listing, off until the owner lists
// it, then announced and listed a moment later; and a search over a handful of listed sandboxes: three people's own, and
// projects and services, among them one whose address did not answer (unconfirmed, with why), one on an own domain with
// vouches, and the research desk this sandbox already has as a contact. Nothing is signed or checked: cards only have
// the shapes the contract parses.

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

// Checked at its own address, with nothing more to say for it.
const plain = (card: S2sDirectoryCard): S2sDirectoryHit => ({ card, confirmed: true, ownDomain: false, vouches: 0, trustedVouches: 0 });

const LISTED: readonly S2sDirectoryHit[] = [
    {
        ...plain(
            cardOf(`marta-home`, `Marta Zielińska`, `marta.example`, {
                description: `Climbing, sourdough and far too many houseplants. Write if you are around Kraków.`,
                keywords: [`climbing`, `baking`, `kraków`],
                languages: [`pl`, `en`],
                personal: true,
            }),
        ),
        ownDomain: true,
        vouches: 1,
    },
    plain(
        cardOf(`tomas-own`, `Tomás Ferreira`, `tomas-88d.intentic.app`, {
            description: `Jazz guitarist in Porto. My agent keeps the gig calendar; ask it for dates, ask me about music.`,
            keywords: [`jazz`, `guitar`, `porto`],
            languages: [`pt`, `en`, `es`],
            personal: true,
        }),
    ),
    plain(
        cardOf(`ines-own`, `Inès`, `ines-2b0.intentic.app`, {
            description: `Reading group on Thursdays, open to newcomers.`,
            keywords: [`books`],
            languages: [`fr`],
            personal: true,
        }),
    ),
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
    plain(
        cardOf(`parcelwise`, `Parcelwise`, `parcels.example`, {
            description: `Compares carriers for a shipment and books the pickup. Send size, weight and both addresses.`,
            keywords: [`shipping`, `carriers`],
            languages: [`en`, `de`],
            offers: [`message`, `task`],
        }),
    ),
    plain(
        cardOf(`oss-triage`, `Triage for open source`, `oss-triage-5e1.intentic.app`, {
            description: `Sorts new issues, asks for the missing steps and links duplicates. Free for public repositories.`,
            keywords: [`open source`, `issues`, `github`],
            languages: [`en`],
            offers: [`message`, `task`],
        }),
    ),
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

let listing: S2sListing = S2sListingSchema.parse({ personal: false });
let announcedAt: number | undefined;
let seq = 0;

const cardHere = (at: URL): S2sDirectoryCard => {
    const document = identityDocument(at);
    return cardOf(document.sandbox, document.name ?? document.host, document.domains[0] ?? document.host, {
        description: listing.description,
        keywords: listing.keywords,
        languages: listing.languages,
        offers: listing.offers,
        ...(listing.personal === true ? { personal: true } : {}),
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

export const searchDirectory = (typed: string): S2sDirectoryResults => {
    const words = typed.trim().toLowerCase();
    const hits = LISTED.filter(({ card }) =>
        words === `` ? true : [card.name, card.description, ...card.keywords].some((text) => text.toLowerCase().includes(words)),
    );
    // A card the address contradicts is left out and counted: one, for any search the translator answers.
    return { hits, dropped: hits.some((hit) => hit.card.sandbox === `lexicon`) ? 1 : 0 };
};

/* THE OTHER PLATFORMS a sandbox is listed on besides its home (schemas/s2s-listing.ts), each sandbox's own by the address
   it was asked at. The demo's own sandboxes are home on the demo's platform and listed on intentic.dev as well, where
   their card stands as the listing does; one the visitor attached by its address is home on a platform of its own, so
   the editor asks it for a consent to be listed on the demo's platform too. A platform removed drops its card a moment
   later, as a withdrawal the platform answers. */

const ELSEWHERE = `https://api.intentic.dev`;
const DEMO_PLATFORM = `https://api.demo.invalid`;

interface ListedOnHere {
    readonly platform: string;
    readonly addedAt: number;
    withdrawnAt?: number;
}
const listedOn = new Map<string, ListedOnHere[]>();

// Home here unless the visitor attached it by its address, which says it runs under a platform of its own.
const homedHere = (at: URL): boolean => rowAt(at.origin)?.providedAddress !== true;

const entriesAt = (at: URL): ListedOnHere[] => {
    const held = listedOn.get(at.origin) ?? (homedHere(at) ? [{ platform: ELSEWHERE, addedAt: Date.now() - 30 * DAY }] : []);
    listedOn.set(at.origin, held);
    return held;
};

const stateOf = ({ platform, addedAt, withdrawnAt }: ListedOnHere, now: number): S2sListedOn => {
    if (withdrawnAt !== undefined) {
        return { platform, addedAt, state: `withdrawing` };
    }
    if (!listing.listed || announcedAt === undefined) {
        return { platform, addedAt, state: `off` };
    }
    const since = Math.max(announcedAt, addedAt);
    return now - since >= ANNOUNCE_MS ? { platform, addedAt, state: `listed`, at: since + ANNOUNCE_MS } : { platform, addedAt, state: `announcing` };
};

export const listedOnAt = (at: URL): S2sListingPlatforms => {
    const now = Date.now();
    const kept = entriesAt(at).filter((entry) => entry.withdrawnAt === undefined || now - entry.withdrawnAt < ANNOUNCE_MS);
    listedOn.set(at.origin, kept);
    const row = rowAt(at.origin);
    const home = row === undefined ? {} : { platformId: homedHere(at) ? row.id : `elsewhere-${row.id}` };
    return { home, platforms: kept.map((entry) => stateOf(entry, now)) };
};

// The consent the editor hands its platform: an s2s/2 document of this sandbox's, and the statement signed under it.
export const listingConsent = (at: URL, platform: string): S2sListingConsent => {
    if (platform === DEMO_PLATFORM && homedHere(at)) {
        refuse(`That platform is this sandbox's home, which lists it already.`, 409);
    }
    listedOn.set(at.origin, [...entriesAt(at).filter((entry) => entry.platform !== platform), { platform, addedAt: Date.now() }]);
    const document = identityDocument(at);
    const fingerprint = fingerprintOf(document.sandbox, `isk2:`);
    const issuedAt = Date.now();
    return {
        identity: {
            v: 2,
            sandbox: document.sandbox,
            name: document.name,
            host: document.host,
            domains: document.domains,
            keys: { hsig: fingerprint.slice(5), hkem: fingerprintOf(`${document.sandbox}/kem`).slice(5) },
            fingerprint,
            protocols: [`s2s/2`],
            issuedAt: document.issuedAt,
            sig: SIG,
        },
        consent: {
            v: 1,
            type: `listing`,
            act: `consent`,
            sandbox: document.sandbox,
            fingerprint,
            platform,
            account: DEMO_USER.email,
            issuedAt,
            validUntil: issuedAt + S2S_LISTING_STATEMENT_VALID_MAX_MS,
            sig: SIG,
        },
    };
};

export const unlistFrom = (at: URL, host: string): S2sListingPlatforms => {
    const entry = entriesAt(at).find((each) => new URL(each.platform).host === host) ?? refuse(`${host} does not list this sandbox.`, 404);
    entry.withdrawnAt ??= Date.now();
    return listedOnAt(at);
};
