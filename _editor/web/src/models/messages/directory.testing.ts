import type { S2sDirectoryCard, S2sDirectoryHit } from "@intentic/sandbox-contract/schemas/s2s";

// Directory fixtures the listing's and the search's suites share: a signed card as the contract shapes it (its signature
// a stand-in, since nothing in the editor checks one), and a search hit around it.

export const directoryCard = (extra: Partial<S2sDirectoryCard> = {}): S2sDirectoryCard => ({
    v: 1,
    type: `directory-card`,
    sandbox: `sbx-ada`,
    address: `ada.intentic.app`,
    fingerprint: `isk1:${`a`.repeat(52)}`,
    name: `Ada's translations`,
    description: `Translations between English and Polish.`,
    keywords: [`translation`, `polish`],
    languages: [`en`, `pl`],
    offers: [`message`],
    seq: 1,
    issuedAt: 1,
    validUntil: 2,
    sig: { hsig: `s` },
    ...extra,
});

export const directoryHit = (extra: Partial<S2sDirectoryHit> = {}, card: Partial<S2sDirectoryCard> = {}): S2sDirectoryHit => ({
    card: directoryCard(card),
    confirmed: true,
    ownDomain: false,
    vouches: 0,
    trustedVouches: 0,
    ...extra,
});
