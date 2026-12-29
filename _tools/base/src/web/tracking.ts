// WHAT AN ADDRESS CARRIES THAT IS NOT ITS PLACE: a number that tells the site which click, mail or person this visit came
// of. The person's own browser frees a link to another site of it as it is followed, and a page that was come to with one
// stands at its address without it, so the number is in no history and no bookmark. A link that goes by way of a site that
// only notes who leaves for where goes straight there.
//
// A LINK THAT IS PASSED ON (2026-12-29, `passedOn`) is freed of more: of what says how the one who copied it got there, which
// their own visit may go on telling the site, and of what a site's own share button puts on to know who sent it to whom.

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
/** What only says how somebody got to a page, on any site. */
const WAYS = /^(?:utm_|mtm_|hsa_|pk_(?:campaign|kwd|source|medium|content|cid)$|mc_cid$|_ga$)/;
/** The same by the names one site has for it, which mean something else elsewhere (`t` is a time at most of them, `s` a search).
 *  Never whom a shop pays for having sent a buyer (`tag`, `campid`): that is between those two. */
const SITES_WAYS: readonly { readonly at: RegExp; readonly names: RegExp }[] = [
    { at: /(?:^|\.)(?:youtube\.com|youtu\.be)$/, names: /^(?:si|pp|feature)$/ },
    { at: /(?:^|\.)spotify\.com$/, names: /^(?:si|nd|dlsi)$/ },
    { at: /(?:^|\.)(?:x|twitter)\.com$/, names: /^(?:s|t|ref_src|ref_url|cxt)$/ },
    { at: /(?:^|\.)tiktok\.com$/, names: /^(?:_r|_t|_d|is_from_webapp|sender_device|sender_web_id|web_id|is_copy_url|share_\w+|u_code|tt_from)$/ },
    { at: /(?:^|\.)reddit\.com$/, names: /^(?:share_id|rdt|\$\w+)$/ },
    { at: /(?:^|\.)facebook\.com$/, names: /^(?:mibextid|rdid|share_url|__tn__|__cft__\[\d*\]|__cft__%5b\d*%5d|paipv|eav|_rdr)$/ },
    { at: /(?:^|\.)linkedin\.com$/, names: /^(?:trk|trackingid|lipi|refid|rcm)$/ },
    {
        at: /(?:^|\.)amazon\.[a-z.]{2,6}$/,
        names: /^(?:ref_?|p[fd]_rd_\w+|qid|sr|crid|sprefix|dib|dib_tag|content-id|cv_ct_cx|_encoding|social_share)$/,
    },
    { at: /(?:^|\.)ebay\.[a-z.]{2,6}$/, names: /^(?:_trkparms|_trksid|amdata|itmprp|itmmeta)$/ },
    { at: /(?:^|\.)aliexpress\.[a-z.]{2,6}$/, names: /^(?:spm|scm\w*|algo_\w+|pdp_npi|gps-id|pvid|curpageloguid|utparam\S*)$/ },
    { at: /(?:^|\.)bbc\.(?:com|co\.uk)$/, names: /^at_/ },
    {
        at: /^(?:www\.)?google\.[a-z.]{2,6}$/,
        names: /^(?:ei|ved|sca_esv|sca_upv|gs_lcp|gs_lcrp|gs_lp|sclient|biw|bih|dpr|oq|aqs|uact|sourceid|sxsrf|iflsig)$/,
    },
    { at: /(?:^|\.)bing\.com$/, names: /^(?:cvid|form|qs|sp|sc|pq|lq|ghsh|ghacc|ghpl)$/ },
];
/** Amazon has the way somebody came in the path too: `/dp/B0ABC/ref=sr_1_3`. */
const SHOPS_WAY = /\/ref=[^/]*$/;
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

/** `address` without the parts of it `isOut` says are none of its place; the very same text where it has none. */
const without = (address: string, isOut: (name: string, host: string) => boolean): string => {
    const url = parsed(address);
    if (url === undefined || url.search.length < 2 || LETTERS.test(url.pathname + url.search)) {
        return address;
    }
    // Kept as they are written: a site may read what it wrote and nothing that means the same.
    const parts = url.search.slice(1).split(`&`);
    const kept = parts.filter((part) => !isOut((part.split(`=`, 1)[0] ?? ``).toLowerCase(), url.hostname));
    if (kept.length === parts.length) {
        return address;
    }
    url.search = kept.join(`&`);
    return url.href;
};

/** `address` without the number of the click; the very same text where it has none. */
export const withoutNumbers = (address: string): string => without(address, (name) => NUMBERS.has(name));

/** Where a link to `address` goes, without anybody told that it was followed. */
export const freed = (address: string): string => {
    const url = parsed(address);
    const to = url === undefined ? undefined : straight(url);
    return to === undefined ? address : withoutNumbers(to === url ? address : to.href);
};

const isWay = (name: string, host: string): boolean =>
    NUMBERS.has(name) || WAYS.test(name) || SITES_WAYS.some(({ at, names }) => at.test(host) && names.test(name));

/** `address` as it is copied to be sent to somebody: its place, and nothing of whoever copies it. */
export const passedOn = (address: string): string => {
    const url = parsed(address);
    if (url === undefined) {
        return address;
    }
    const to = straight(url);
    const isShop = /(?:^|\.)amazon\.[a-z.]{2,6}$/.test(to.hostname) && SHOPS_WAY.test(to.pathname);
    if (isShop) {
        to.pathname = to.pathname.replace(SHOPS_WAY, ``);
    }
    return without(isShop || to !== url ? to.href : address, isWay);
};
