// WHAT ONLY ADVANCED DRAWS on Settings ▸ Messages, named once: the page (SandboxMessages.vue) and its outline
// (MessagesOutline.vue) read one level under one name, and a search answer landing on any of these cards opens Advanced
// for the visit.

/** The page's level is kept under this name (parts/sandbox/pageDetail.ts). */
export const MESSAGES_PAGE = `messages`;

/** The cards, by their `data-setting` ids: the card's search words and what it is open to, then the groups under the directory. */
export const MESSAGES_ADVANCED = [`messages-keywords`, `messages-offers`, `messages-domains`, `messages-vouches`, `messages-security`] as const;
