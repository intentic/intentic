# share-viewer

The page a shared link opens on the share host: it takes the key from the link's `#fragment`, decrypts the copy in the recipient's browser, and shows it.

It shows files, folders and conversations, asking for a password or a sign-in first when the link has one.

## Rules

- The key stays in the tab: no request carries it and nothing stores it. The report form is the exception; it includes the link's key unless the reader unticks it.
- Shared HTML runs only in `frame.html`, sandboxed without `allow-same-origin`. Never add it.
- The frame is built alone, as a classic script, because an opaque origin cannot load the viewer's modules.
- No inline script and no `eval`: each HTML file gets a strict CSP.
- A changed, swapped or short blob must refuse to open.
- A conversation is drawn by the chat's own components. What needs a live chat is absent from the surface it gives them, never restyled here.
- Dark wears the editor's Sunset, from its own skin sheets. Never set `data-wallpaper`: those sheets name pictures only the editor serves.

## Key files

- [src/session.ts](src/session.ts): one visit, from status to files.
- [src/open.ts](src/open.ts): fetching and decrypting.
- [src/link.ts](src/link.ts): the id and key from the address.
- [src/renderers.ts](src/renderers.ts): which view draws a file.
- [src/conversation/SharedConversation.vue](src/conversation/SharedConversation.vue): a shared conversation.
- [src/conversation/record.ts](src/conversation/record.ts): its rows, older copies included.
- [src/frame/frame.ts](src/frame/frame.ts): the sandboxed frame.
