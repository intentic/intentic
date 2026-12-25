// WHAT TELLS THAT A BOX IS AN ADVERT'S: the word a site must write over one, and the names it gives the boxes it keeps for
// one. Neither is proof by itself. A page may be about advertising, and a site of small ads calls its goods "ads", so
// either counts only for a box that has nothing in it (leftovers.ts).

/** What is no part of what a page shows. */
export const SILENT = new Set([`script`, `style`, `noscript`, `template`, `link`, `meta`, `br`, `source`, `param`]);

/** "Advert" in the languages of the lists, as sites write it over one. */
const WORDS = [
    `ad|ads|adverts?|advertisements?|advertising|advertise with us`,
    `reklam[aey]?|reklame|reclam[aeă]|реклама|реклами`,
    `anzeigen?|werbung|advertentie|annonse?r?|mainos|auglýsing`,
    `publicité|publicidade?|pubblicità|anuncios?|anúncios?`,
    `hirdetés|inzerce|inzerát|oglas|reklaam|διαφήμιση`,
    `iklan|quảng cáo|โฆษณา|広告|廣告|广告|광고|إعلان|اعلان|פרסומת`,
].join(`|`);
/** What follows it where it stands between two paragraphs. */
const GOES_ON = [
    `czytaj dalej|dalsza część (?:tekstu|artykułu|materiału) poniżej|przewiń(?:,)? aby czytać dalej`,
    `(?:article|story|content)? ?continues? (?:reading )?(?:the main story|below|after (?:the )?(?:ad|advertisement))?`,
    `scroll (?:down )?to continue(?: reading| with content)?|keep reading|skip (?:ad|advertisement)`,
    `artikel (?:geht|wird) .{0,24}|weiterlesen|lire la suite|sigue leyendo|continua a leggere`,
].join(`|`);
const LABEL = new RegExp(String.raw`^[\s\p{P}\p{S}]*(?:${WORDS})(?:[\s\p{P}\p{S}]+(?:${GOES_ON}))?[\s\p{P}\p{S}]*$`, `iu`);
/** The longest a label is: anything longer is not looked at. */
const LABEL_LENGTH = 64;

/** Whether `text`, all of what an element says, is the word over an advert and nothing else. */
export const isLabel = (text: string): boolean => text.length <= LABEL_LENGTH && LABEL.test(text);

/** What a site writes on a thing of its own that somebody paid for. */
const PAID = [
    `(?:materiał|mat[.]|artykuł|tekst|wpis|post|treść|content) (?:sponsorowan[aye]|promocyjn[aye]|reklamow[aye]|partnera)|sponsorowan[aye]`,
    `(?:sponsored|paid|promoted) (?:content|post|article|story|by .{1,30})|sponsored|paid (?:partnership|for by .{1,30})|partner content|advertorial`,
    `gesponsert(?:er (?:beitrag|artikel|inhalt))?|bezahlter inhalt|contenu (?:sponsorisé|partenaire)|sponsorisé|patrocinado|contenido patrocinado|conteúdo patrocinado|sponsorizzato|contenuto sponsorizzato|gesponsord|sponzorováno|спонсорский материал|на правах рекламы`,
].join(`|`);
const PAID_WORDS = new RegExp(String.raw`^[\s\p{P}\p{S}]*(?:${PAID})[\s\p{P}\p{S}]*$`, `iu`);

/** Whether `text`, all of what an element says, tells that what it is on was paid for. */
export const isPaid = (text: string): boolean => isLabel(text) || (text.length <= LABEL_LENGTH && PAID_WORDS.test(text));

const BOX = `slot|unit|place|placeholder|placement|container|wrapper|wrap|box|space|zone|area|holder|banner|block|spot|frame|rail|column|billboard|leaderboard|rectangle|skyscraper|halfpage|half-page|mpu|view|label|reserved|inner|outer|section`;
const ADVERT = `ads?|adv|advert|advertisement|advertising|reklam[ay]?|werbung|anzeige|publicite|publicidad|pubblicita|dfp`;
const NAMES = new RegExp(
    [
        `(?:^|[^a-z])(?:${ADVERT})[-_]?(?:${BOX})(?:$|[^a-z])`,
        `(?:^|[^a-z])(?:${BOX})[-_]?(?:${ADVERT})(?:$|[^a-z])`,
        `[-_]ads?(?:$|\\s)`,
        `(?:^|[^a-z])(?:div-gpt-ad|google-ads|google_ads|adsbygoogle|adsense|adform|advertisement|dfp|with-ads?|has-ads?|gpt-ad)(?:$|[^a-z])`,
    ].join(`|`),
);

/** What is in every one of those names; most have none of it. */
const MAYBE = /ad|rekl|werb|anzeig|publi|pubbl|dfp/i;

// A page has a few hundred names and writes each on many elements.
const known = new Map<string, boolean>();
const KNOWN_MOST = 20_000;

/** Whether `one` is named as a place for adverts: `ad-container`, `AdSlotPlaceholder_x1`, `div-gpt-ad-123`, `<ad-slot>`. */
export const isNamed = (one: Element): boolean => {
    const names = `${one.localName.includes(`-`) ? one.localName : ``} ${one.getAttribute(`id`) ?? ``} ${one.getAttribute(`class`) ?? ``}`;
    if (!MAYBE.test(names)) {
        return false;
    }
    const before = known.get(names);
    if (before !== undefined) {
        return before;
    }
    if (known.size >= KNOWN_MOST) {
        known.clear();
    }
    const is = NAMES.test(names.replace(/([a-z\d])([A-Z])/g, `$1-$2`).toLowerCase());
    known.set(names, is);
    return is;
};
