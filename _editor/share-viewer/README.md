# share-viewer

The page a shared link opens on the share host: it takes the key from the link's `#fragment`, decrypts the copy in the
recipient's browser, and shows it.

```mermaid
flowchart LR
    link(["Link<br/>/s/id#key"]) --> viewer["index.html<br/>the viewer"]
    viewer -->|"status, unlock, sign-in, report"| api["Share host API<br/>SHARE_VIEWER_PATHS"]
    api -->|"ishare/1 blobs, by Range"| viewer
    viewer -->|"decrypted files, postMessage once"| frame["frame.html<br/>opaque frame"]
    viewer -->|"conversation.json, lazy"| share["share-view<br/>mount.ts"]
```

The platform serves `dist/` on the share host: `index.html` at `GET /s/{id}`, `frame.html`, and `/assets/*`, resolved
through this package's `./page` export. Each HTML file gets its own CSP, and neither runs an inline script.

- **One visit.** `link.ts` reads the share id from the path and the secret from the fragment; a link missing either
  says it is incomplete. `session.ts` asks the host for the share's status, holds the visitor at a password or sign-in
  wall when the share has one, then opens the manifest and each file on demand. Expired, removed, held and unknown
  shares each get one calm sentence.
- **Decryption here.** `open.ts` opens the manifest under the link's master (its secret, and the password's key on a
  password share), then each file under the content key the manifest carries. It fetches a blob whole when it is small
  and by `Range`, 32 chunks at a time, when it is large, opening each 64 KiB chunk with `ishareOpener` from the sandbox
  contract and checking every size against the manifest. A changed byte, one blob served as another, or a short blob refuses to open. The pass a wall handed out
  goes with every blob fetch as `authorization: Bearer`.
- **Walls.** A password is stretched with scrypt in this page (with progress) and only a check derived from it is
  sent; the host counts attempts and names a wait. An invite share proves an address by a mailed code, or by Google
  Identity Services when the host gives a client id (the script loads only then).
- **Drawn by type** (`renderers.ts`). PDF through pdf.js (the version `_extensions/viewers` uses, worker from
  `/assets`, fit to width, pinch to zoom), pictures, audio and video, Markdown through the kit's sanitising engine,
  text and code through the kit's highlighter, HTML in the opaque frame, and a download card for anything else. Every
  file can be downloaded.
- **Folders.** A file list beside the open file (a drawer on a phone), starting at the manifest's entry. A folder
  whose entry is `index.html` opens as a site: its pages, stylesheets, scripts and pictures all come from the set.
- **Conversations.** `conversation.json` is drawn by share-view's own components through `mountShareConversation`,
  imported only when a conversation is opened. Its pictures come from the set as blob URLs and its pages run in the
  opaque frame.
- **Reader's settings.** Language from the browser (en, pl, de, es, fr, this page's own catalog under `viewer.`),
  colour scheme from the OS, followed live. Phone first.

## Security model

- **The key stays in this tab.** It lives only in the fragment, which browsers never send, and in memory. No request
  carries it, nothing stores it, and the page sends no referrer. The one exception is the report form: its "include
  the link's key" box is ticked by default and explained, so reviewers can open what is reported; unticked, the
  report goes without it.
- **Shared HTML never runs in the page that holds the key.** It runs in `frame.html`, embedded with
  `sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"` and
  never `allow-same-origin`, so its origin is opaque: it cannot read the viewer, its storage or the host's API as the
  viewer. The viewer posts it the decrypted files once; `src/frame/frame.ts` takes the first well-formed message from
  its parent and no other, makes a blob URL per file, rewrites `src`, `href`, `srcset` and CSS `url()` (linked
  stylesheets too) to them, and writes the page. A link to another page of the set renders the same way; a
  reference to a file the set lacks loads nothing rather than reaching the share host.
- **The frame shares no code with the viewer.** `vite.frame.config.ts` builds it alone, as one classic script: an
  opaque origin fetches a module script in CORS mode, which the host's `/assets` does not answer.
- **Strict CSP on the viewer.** Scripts from `'self'` (and Google's client, for invite shares), no inline script, no
  `eval`, no framing of the viewer. `public/assets/scheme.js` sets the colour scheme before first paint as a file for
  that reason.

## Key files

- [src/ViewerApp.vue](src/ViewerApp.vue) — the page: which screen a visit is on, the top bar, the report dialog.
- [src/session.ts](src/session.ts) — one visit: status, walls, pass renewal, the manifest, files.
- [src/open.ts](src/open.ts) — fetching and decrypting a blob, whole or chunk by chunk.
- [src/api.ts](src/api.ts) — the share host's viewer API, refusals as codes.
- [src/link.ts](src/link.ts) — the share id and key from the address.
- [src/renderers.ts](src/renderers.ts) — which view draws a file.
- [src/frame/frame.ts](src/frame/frame.ts) and [src/frame/rewrite.ts](src/frame/rewrite.ts) — the opaque frame and the
  reference rewriting it does.
- [vite.config.ts](vite.config.ts) and [vite.frame.config.ts](vite.frame.config.ts) — the two builds into `dist/`.

## Commands

```sh
pnpm --filter @intentic/share-viewer build
pnpm --filter @intentic/share-viewer test
```
