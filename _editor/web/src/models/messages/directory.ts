import {
    S2S_CARD_OFFERS,
    type S2sCardOffer,
    type S2sDirectoryHit,
    type S2sListing,
    S2sListingSchema,
    type S2sListingView,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Tone } from "@intentic/ui";
import { activeLocale, t } from "@intentic/ui/i18n";
import { type MaybeRefOrGetter, computed, onScopeDispose, ref, toValue, watch } from "vue";
import { floorUnlessPushed } from "../../client/sandbox/daemon/runtimePushes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { S2S_DIRECTORY, S2S_LISTING } from "../../lib/queryKeys";
import { useMessagesApi } from "./messagesApi";

// THE DIRECTORY as the editor draws it (contract: schemas/s2s-directory.ts): this sandbox's listing, whose words Settings ▸
// Messages edits as its profile and whose switch it shows apart (features/sandbox/messages/identity/), and a search of it, which the add-contact pane
// runs on what the reader types (features/messages/contacts/DirectoryResults.vue), and with nothing typed yet asks with
// no words, which the platform answers with who there is to meet: other owners' sandboxes, people's own and the rest in
// turn, before the reader knows a name. Listing is off by default and a maintainer's; a search is anyone's, and every hit was checked by
// the daemon at the card's own address first.

/** Whether the daemon serves the listing: an older one leaves the section out. */
export const listingServed = (): boolean => supportsRoute(`directory.listing`);
/** Whether the daemon searches the directory: an older one leaves the search out of the add-contact pane. */
export const directoryServed = (): boolean => supportsRoute(`directory.search`);

// While the directory has not answered an announce yet, the listing is read again when it does (the daemon's `directory`
// push), or this often from a daemon that does not push it, so its state moves on by itself.
const ANNOUNCING_REFRESH_MS = 5000;
// A search waits for the typing to stop; fewer letters than this search by nothing, and browse instead.
const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_MIN = 2;

/** The words a search asks by: none (who there is to meet) until there are enough to narrow it. */
export const searchWords = (typed: string): string => {
    const words = typed.trim();
    return words.length < SEARCH_MIN ? `` : words;
};

// How many cards a pane shows at once: six of each kind, whole rows of a grid two or three across.
const CARDS_SHOWN = 12;

/** A group of the directory's cards: people's own sandboxes, or everything else listed. */
export interface DirectoryGroup {
    readonly kind: `people` | `projects`;
    readonly hits: readonly S2sDirectoryHit[];
}

/** The hits by kind, people first, a kind with none left out. Browsing, one that is a contact already goes last: the
 *  reader came for whom they do not know. A search keeps the order it was answered in. */
export const directoryGroups = (hits: readonly S2sDirectoryHit[], browsing: boolean): readonly DirectoryGroup[] => {
    const known = (hit: S2sDirectoryHit): number => Number(hit.contact !== undefined);
    const ordered = browsing ? hits.toSorted((a, b) => known(a) - known(b)) : hits;
    const groups: readonly DirectoryGroup[] = [
        { kind: `people`, hits: ordered.filter((hit) => hit.card.personal === true) },
        { kind: `projects`, hits: ordered.filter((hit) => hit.card.personal !== true) },
    ];
    return groups.filter((group) => group.hits.length > 0);
};

/** This sandbox's listing and where it stands with the directory, read only by a maintainer, whom the daemon answers it to. */
export const useListing = (enabled: MaybeRefOrGetter<boolean>) => {
    const api = useMessagesApi();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_LISTING.of(),
        queryFn: () => api.listing(),
        enabled: computed(() => toValue(enabled) && listingServed()),
        // allow(product-polling): only for a daemon that does not push `directory` (floorUnlessPushed), and only while announcing
        refetchInterval: (read) => (read.state.data?.directory.state === `announcing` ? floorUnlessPushed(`directory`, ANNOUNCING_REFRESH_MS) : false),
    });
    return { loaded, view: computed(() => query.data.value) };
};

/** The directory's cards for what the reader typed, once they stop typing; for a letter or none, who there is to meet. */
export const useDirectorySearch = (words: MaybeRefOrGetter<string>, enabled: MaybeRefOrGetter<boolean> = true) => {
    const api = useMessagesApi();
    const settled = ref(searchWords(toValue(words)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    watch(
        () => searchWords(toValue(words)),
        (now) => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                settled.value = now;
            }, SEARCH_DEBOUNCE_MS);
        },
    );
    onScopeDispose(() => clearTimeout(timer));
    const asking = computed(() => toValue(enabled) && directoryServed());
    const { query } = useSandboxQuery({
        queryKey: computed(() => S2S_DIRECTORY.of(settled.value)),
        queryFn: () => api.directory(settled.value === `` ? { limit: CARDS_SHOWN } : { q: settled.value, limit: CARDS_SHOWN }),
        enabled: asking,
        staleTime: 30_000,
    });
    return {
        /** The words the shown results answer, which trail the field by the debounce; empty while browsing. */
        settled,
        /** Whether the shown results are who there is to meet rather than a search's. */
        browsing: computed(() => settled.value === ``),
        results: computed(() => (asking.value ? query.data.value : undefined)),
        searching: computed(() => asking.value && query.isFetching.value),
        error: computed(() => (asking.value ? query.error.value : null)),
    };
};

/** Where the listing stands, in words: a short badge and its tone, the sentence the switch reads with (what being listed,
 *  or not, means now) and, when an announce did not land, what the directory or the way to it said. */
export interface ListingStateWords {
    readonly badge: string;
    readonly tone: Tone;
    readonly line: string;
    readonly problem?: string;
}

/** The states the switch alone does not say: on with no answer yet, held back, refused or unreachable, nowhere to list. */
export const listingStateShown = (state: S2sListingView[`directory`][`state`]): boolean => state !== `off` && state !== `listed`;

export const listingStateWords = (view: Pick<S2sListingView, `directory`>): ListingStateWords => {
    const { state, error } = view.directory;
    switch (state) {
        case `off`:
            return { badge: t(`sandbox.messages.listing.state.off`), tone: `neutral`, line: t(`sandbox.messages.listing.state.offLine`) };
        case `announcing`:
            return { badge: t(`sandbox.messages.listing.state.announcing`), tone: `info`, line: t(`sandbox.messages.listing.state.announcingLine`) };
        case `listed`:
            return { badge: t(`sandbox.messages.listing.state.listed`), tone: `success`, line: t(`sandbox.messages.listing.state.listedLine`) };
        case `hidden`:
            return { badge: t(`sandbox.messages.listing.state.hidden`), tone: `warning`, line: t(`sandbox.messages.listing.state.hiddenLine`) };
        case `failed`:
            return {
                badge: t(`sandbox.messages.listing.state.failed`),
                tone: `danger`,
                line: t(`sandbox.messages.listing.state.failedLine`),
                problem: error ?? t(`sandbox.messages.listing.state.noReason`),
            };
        case `no-platform`:
            return { badge: t(`sandbox.messages.listing.state.noPlatform`), tone: `neutral`, line: t(`sandbox.messages.listing.state.noPlatformLine`) };
    }
};

/** The listing as its fields edit it: the lists as the text a person types, comma-separated. */
export interface ListingDraft {
    listed: boolean;
    description: string;
    keywords: string;
    languages: string;
    offers: S2sCardOffer[];
    /** One person's own sandbox; undefined from a daemon that keeps no such mark. */
    personal: boolean | undefined;
}

/** The words of a comma-separated field, trimmed, each once, in the order typed. */
export const wordsOf = (text: string): string[] => [...new Set(text.split(/[,\n]/u).map((word) => word.trim()).filter((word) => word !== ``))];

export const draftOf = (listing: S2sListing): ListingDraft => ({
    listed: listing.listed,
    description: listing.description,
    keywords: listing.keywords.join(`, `),
    languages: listing.languages.join(`, `),
    offers: [...listing.offers],
    personal: listing.personal,
});

/** What the draft saves as, the offers in the contract's order. */
export const listingOf = (draft: ListingDraft): S2sListing => ({
    listed: draft.listed,
    description: draft.description.trim(),
    keywords: wordsOf(draft.keywords),
    languages: wordsOf(draft.languages),
    offers: S2S_CARD_OFFERS.filter((offer) => draft.offers.includes(offer)),
    ...(draft.personal === undefined ? {} : { personal: draft.personal }),
});

const sameListing = (a: S2sListing, b: S2sListing): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Whether the draft says anything the saved listing does not. */
export const draftChanged = (draft: ListingDraft, saved: S2sListing): boolean => !sameListing(listingOf(draft), listingOf(draftOf(saved)));

/** Why the draft cannot be saved as it is, in words, or undefined while it can. */
export const draftProblem = (draft: ListingDraft): string | undefined => {
    const parsed = S2sListingSchema.safeParse(listingOf(draft));
    if (parsed.success) {
        return undefined;
    }
    const field = String(parsed.error.issues[0]?.path[0] ?? ``);
    switch (field) {
        case `description`:
            return t(`sandbox.messages.listing.problem.description`);
        case `keywords`:
            return t(`sandbox.messages.listing.problem.keywords`);
        case `languages`:
            return t(`sandbox.messages.listing.problem.languages`);
        default:
            return t(`sandbox.messages.listing.problem.other`);
    }
};

// One per language the app is read in: the directory names the languages of every card it lists.
const languageNames = new Map<string, Intl.DisplayNames>();

/** A language tag as the reader's own word for it ("pl" as "Polish", "polski"); a tag Intl cannot name is left as it is. */
export const languageName = (tag: string): string => {
    const locale = activeLocale.value;
    try {
        const names = languageNames.get(locale) ?? new Intl.DisplayNames([locale], { type: `language` });
        languageNames.set(locale, names);
        return names.of(tag) ?? tag;
    } catch {
        return tag;
    }
};

/** Why a card's address did not confirm it, without that address, which the card shows above it: the daemon's "x.app
 *  did not answer: asleep" reads "Did not answer: asleep"; none given, the general reason. */
export const problemWords = (hit: Pick<S2sDirectoryHit, `card` | `problem`>): string => {
    const problem = hit.problem?.trim() ?? ``;
    if (problem === ``) {
        return t(`sandbox.messages.directory.unconfirmedWhy`);
    }
    const lead = `${hit.card.address.toLowerCase()} `;
    const rest = problem.toLowerCase().startsWith(lead) ? problem.slice(lead.length).trim() : problem;
    return rest.charAt(0).toUpperCase() + rest.slice(1);
};

/** A hit's vouches as a trust hint: how many, and how many of them from issuers this sandbox trusts; none says nothing. */
export const vouchLine = (hit: Pick<S2sDirectoryHit, `vouches` | `trustedVouches`>): string | undefined => {
    if (hit.vouches === 0) {
        return undefined;
    }
    const vouched = t(`sandbox.messages.directory.vouches`, { count: hit.vouches }, hit.vouches);
    return hit.trustedVouches === 0 ? vouched : `${vouched} · ${t(`sandbox.messages.directory.trusted`, { count: hit.trustedVouches })}`;
};
