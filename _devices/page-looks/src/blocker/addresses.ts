// WHAT AN ADDRESS CARRIES THAT IS NOT ITS PLACE: a number that tells the site which click, mail or person this visit came
// of. A link to another site is freed of it as it is followed, and a page that was come to with one stands at its address
// without it, so the number is in no history, no bookmark and no link that is passed on. A link that goes by way of a site
// that only notes who leaves for where goes straight there.

/** The numbers of clicks and people, by the names the networks give them, on any site. What a site reads itself to know what
 *  to show (`ref`, `id`, `source`) is none, nor what only names a campaign (`utm_…`), which says nothing of a person. */
const NUMBERS = new Set(
    [
        `fbclid fbadid gclid gclsrc dclid gbraid wbraid gad_source gad_campaignid msclkid yclid ysclid ymclid ttclid twclid tgclid li_fat_id`,
        `igshid igsh srsltid epik mc_eid ml_subscriber ml_subscriber_hash mkt_tok oly_anon_id oly_enc_id vero_id vero_conv _hsenc _hsmi`,
        `__hssc __hstc __hsfp hsCtaTracking _openstat irclickid wickedid rb_clickid s_cid _branch_match_id _branch_referrer bsft_clkid`,
        `bsft_uid ss_email_id et_rid sfmc_id _gl _bhlid at_recipient_id at_recipient_list adobe_mc_ref guce_referrer guce_referrer_sig`,
    ]
        .join(` `)
        .toLowerCase()
        .split(` `),
);
/** What a letter's own links need to know its reader by. */
const LETTERS = /unsubscribe|optout|opt-out|preferences|emailwebview/i;

/** Sites that stand between a link and its place, and the name each has for the place. */
const BETWEEN: readonly { readonly at: RegExp; readonly place: string }[] = [
    { at: /^(?:l|lm)\.(?:facebook|messenger|instagram)\.com\/(?:l\.php)?$/, place: `u` },
    { at: /^(?:www\.)?google\.[a-z.]{2,6}\/url$/, place: `url` },
    { at: /^(?:www\.)?google\.[a-z.]{2,6}\/url$/, place: `q` },
    { at: /^out\.reddit\.com\//, place: `url` },
    { at: /^(?:www\.)?youtube\.com\/redirect$/, place: `q` },
    { at: /^steamcommunity\.com\/linkfilter\/$/, place: `u` },
    { at: /^t\.umblr\.com\/redirect$/, place: `z` },
    { at: /^(?:www\.)?(?:vk\.com|vk\.ru)\/away\.php$/, place: `to` },
];

const parsed = (address: string | null | undefined): URL | undefined => {
    const url = address === null || address === undefined || !URL.canParse(address) ? undefined : new URL(address);
    return url !== undefined && /^https?:$/.test(url.protocol) ? url : undefined;
};

const straight = (url: URL): URL => {
    const via = `${url.hostname}${url.pathname}`;
    for (const { at, place } of BETWEEN) {
        const to = at.test(via) ? parsed(url.searchParams.get(place)) : undefined;
        if (to !== undefined) {
            return to;
        }
    }
    return url;
};

/** `address` without the number of the click; the very same text where it has none. */
export const withoutNumbers = (address: string): string => {
    const url = parsed(address);
    if (url === undefined || url.search.length < 2 || LETTERS.test(url.pathname + url.search)) {
        return address;
    }
    // Kept as they are written: a site may read what it wrote and nothing that means the same.
    const parts = url.search.slice(1).split(`&`);
    const kept = parts.filter((part) => !NUMBERS.has((part.split(`=`, 1)[0] ?? ``).toLowerCase()));
    if (kept.length === parts.length) {
        return address;
    }
    url.search = kept.join(`&`);
    return url.href;
};

/** Where a link to `address` goes, without anybody told that it was followed. */
export const freed = (address: string): string => {
    const url = parsed(address);
    const to = url === undefined ? undefined : straight(url);
    return to === undefined ? address : withoutNumbers(to === url ? address : to.href);
};
