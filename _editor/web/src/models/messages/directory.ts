import {
    S2S_CARD_OFFERS,
    type S2sCardOffer,
    type S2sDirectoryHit,
    type S2sListing,
    S2sListingSchema,
    type S2sListingView,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Tone } from "@intentic/ui";
import { formatDate } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { type MaybeRefOrGetter, computed, onScopeDispose, ref, toValue, watch } from "vue";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { S2S_DIRECTORY, S2S_LISTING } from "../../lib/queryKeys";
import { useMessagesApi } from "./messagesApi";

// THE DIRECTORY as the editor draws it (contract: schemas/s2s-directory.ts): this sandbox's listing, which the Identity
// section edits (features/sandbox/messages/identity/ListingRows.vue), and a search of it, which the add-contact pane
// runs on what the reader types (features/messages/contacts/DirectoryResults.vue). Listing is off by default and a
// maintainer's; a search is anyone's, and every hit was checked by the daemon at the card's own address first.

/** Whether the daemon serves the listing: an older one leaves the section out. */
export const listingServed = (): boolean => supportsRoute(`GET /s2s/me/listing`);
/** Whether the daemon searches the directory: an older one leaves the search out of the add-contact pane. */
export const directoryServed = (): boolean => supportsRoute(`GET /s2s/directory`);

// While the directory has not answered an announce yet, the listing is read again this often, so its state moves on by itself.
const ANNOUNCING_REFRESH_MS = 5000;
// A search waits for the typing to stop, and asks nothing for fewer letters than this.
const SEARCH_DEBOUNCE_MS = 300;
export const SEARCH_MIN = 2;

/** This sandbox's listing and where it stands with the directory, read only by a maintainer, whom the daemon answers it to. */
export const useListing = (enabled: MaybeRefOrGetter<boolean>) => {
    const api = useMessagesApi();
    const { query, loaded } = useSandboxQuery({
        queryKey: S2S_LISTING.of(),
        queryFn: () => api.listing(),
        enabled: computed(() => toValue(enabled) && listingServed()),
        refetchInterval: (read) => (read.state.data?.directory.state === `announcing` ? ANNOUNCING_REFRESH_MS : false),
    });
    return { loaded, view: computed(() => query.data.value) };
};

/** The directory's cards for what the reader typed, once they stop typing; nothing is asked for a word or two letters. */
export const useDirectorySearch = (words: MaybeRefOrGetter<string>, enabled: MaybeRefOrGetter<boolean> = true) => {
    const api = useMessagesApi();
    const settled = ref(toValue(words).trim());
    let timer: ReturnType<typeof setTimeout> | undefined;
    watch(
        () => toValue(words).trim(),
        (now) => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                settled.value = now;
            }, SEARCH_DEBOUNCE_MS);
        },
    );
    onScopeDispose(() => clearTimeout(timer));
    const asking = computed(() => toValue(enabled) && directoryServed() && settled.value.length >= SEARCH_MIN);
    const { query } = useSandboxQuery({
        queryKey: computed(() => S2S_DIRECTORY.of(settled.value)),
        queryFn: () => api.directory({ q: settled.value }),
        enabled: asking,
        staleTime: 30_000,
    });
    return {
        /** The words the shown results answer, which trail the field by the debounce. */
        settled,
        results: computed(() => (asking.value ? query.data.value : undefined)),
        searching: computed(() => asking.value && query.isFetching.value),
        error: computed(() => (asking.value ? query.error.value : null)),
    };
};

/** Where the listing stands, in words: a short badge, its tone, and the sentence that says more, when there is more. */
export interface ListingStateWords {
    readonly badge: string;
    readonly tone: Tone;
    readonly line?: string;
}

export const listingStateWords = (view: Pick<S2sListingView, `card` | `directory`>): ListingStateWords => {
    const { state, error } = view.directory;
    switch (state) {
        case `off`:
            return { badge: t(`sandbox.messages.listing.state.off`), tone: `neutral` };
        case `announcing`:
            return { badge: t(`sandbox.messages.listing.state.announcing`), tone: `info` };
        case `listed`: {
            const listed: ListingStateWords = { badge: t(`sandbox.messages.listing.state.listed`), tone: `success` };
            return view.card === null ? listed : { ...listed, line: t(`sandbox.messages.listing.state.listedUntil`, { date: formatDate(view.card.validUntil) }) };
        }
        case `hidden`:
            return { badge: t(`sandbox.messages.listing.state.hidden`), tone: `warning`, line: t(`sandbox.messages.listing.state.hiddenLine`) };
        case `failed`:
            return {
                badge: t(`sandbox.messages.listing.state.failed`),
                tone: `danger`,
                line: t(`sandbox.messages.listing.state.failedLine`, { error: error ?? t(`sandbox.messages.listing.state.noReason`) }),
            };
        case `no-platform`:
            return { badge: t(`sandbox.messages.listing.state.noPlatform`), tone: `neutral`, line: t(`sandbox.messages.listing.state.noPlatformLine`) };
    }
};

/** The listing as its form edits it: the lists as the text a person types, comma-separated. */
export interface ListingDraft {
    listed: boolean;
    description: string;
    keywords: string;
    languages: string;
    offers: S2sCardOffer[];
}

/** The words of a comma-separated field, trimmed, each once, in the order typed. */
export const wordsOf = (text: string): string[] => [...new Set(text.split(/[,\n]/u).map((word) => word.trim()).filter((word) => word !== ``))];

export const draftOf = (listing: S2sListing): ListingDraft => ({
    listed: listing.listed,
    description: listing.description,
    keywords: listing.keywords.join(`, `),
    languages: listing.languages.join(`, `),
    offers: [...listing.offers],
});

/** What the draft saves as, the offers in the contract's order. */
export const listingOf = (draft: ListingDraft): S2sListing => ({
    listed: draft.listed,
    description: draft.description.trim(),
    keywords: wordsOf(draft.keywords),
    languages: wordsOf(draft.languages),
    offers: S2S_CARD_OFFERS.filter((offer) => draft.offers.includes(offer)),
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

/** A hit's vouches as a trust hint: how many, and how many of them from issuers this sandbox trusts; none says nothing. */
export const vouchLine = (hit: Pick<S2sDirectoryHit, `vouches` | `trustedVouches`>): string | undefined => {
    if (hit.vouches === 0) {
        return undefined;
    }
    const vouched = t(`sandbox.messages.directory.vouches`, { count: hit.vouches }, hit.vouches);
    return hit.trustedVouches === 0 ? vouched : `${vouched} · ${t(`sandbox.messages.directory.trusted`, { count: hit.trustedVouches })}`;
};
