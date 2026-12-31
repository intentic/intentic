// WHAT ONLY ADVANCED DRAWS on Settings ▸ Contacts, named once: the page (SandboxContacts.vue) and its outline
// (ContactsOutline.vue) read one level under one name, and a search answer landing on any of these cards opens Advanced
// for the visit.

/** The page's level is kept under this name (parts/sandbox/pageDetail.ts). */
export const CONTACTS_PAGE = `messages`;

/** The cards, by their `data-setting` ids: the card's search words and what it is open to, then the groups under the directory. */
export const CONTACTS_ADVANCED = [`contacts-keywords`, `contacts-offers`, `contacts-domains`, `contacts-vouches`, `contacts-security`] as const;
