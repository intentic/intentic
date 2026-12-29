// A SITE AS THE APP NAMES ONE (`_editor/desktop-app`, src-tauri/src/browser/accounts.rs): its origin, `https://github.com`.
// Where the person is signed in to it with another account of theirs as well, that one is a site of its own, asked about and
// allowed by itself: `https://github.com #3 Work`, by the account's number and what they call it. No address reads so, so
// where one is wanted a site is never taken for the wrong one: it is taken for none, unless `originOf` was asked.

const WITH_ACCOUNT = /^(\S+) #\d+ (.+)$/su;

/** The address of a site, whoever is signed in to it. */
export const originOf = (site: string): string => site.split(` #`)[0] ?? site;

/** What the person calls the account a site is signed in with; nothing for the one they usually have. */
export const accountOf = (site: string): string | undefined => WITH_ACCOUNT.exec(site)?.[2];

/** A site as a person says it: `github.com`, with its scheme only where that is not the usual one, and with the account
 *  where it is not the one they usually have: `github.com (Work)`. */
export const shownSite = (site: string): string => {
    const account = accountOf(site);
    const host = originOf(site).replace(/^https:\/\//, ``);
    return account === undefined ? host : `${host} (${account})`;
};
