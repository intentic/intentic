# @intentic/page-looks

The script Intentic Browser runs on every web page: it shows light sites in the dark, takes adverts out of sight, and opens links beside the page.

```dag
{ "title": "What runs where on a page", "direction": "LR",
  "nodes": [{ "id": "app", "label": "Intentic Browser", "note": "Rust: looks.rs, blocker.rs", "accent": "1" },
            { "id": "page", "label": "page.ts", "note": "a world the page cannot see", "accent": "2" },
            { "id": "dark", "label": "dark/", "note": "colours", "accent": "2" },
            { "id": "hiding", "label": "blocker/hiding.ts", "note": "adverts out of sight", "accent": "2" },
            { "id": "lets", "label": "blocker/scriptlets.ts", "note": "in the page's own world", "accent": "3" },
            { "id": "site", "label": "The site's page", "accent": "neutral" }],
  "edges": [{ "from": "app", "to": "page" }, { "from": "page", "to": "dark" }, { "from": "page", "to": "hiding" },
            { "from": "dark", "to": "site" }, { "from": "hiding", "to": "site" }, { "from": "app", "to": "lets" }, { "from": "lets", "to": "site" }] }
```

The app ([desktop-app](../../_editor/desktop-app)) puts one built file, `page/looks.js`, into each document before the
site's first script, in a world of its own. The choices come written into it, so the first frame is right without
asking. What the script cannot do itself it asks the app for by number: a stylesheet of another site's, what to hide here.

## Dark pages

Every colour a page sets is read out of its stylesheets, given a new value, and written back in its place, so what
decided between two rules in the light still does. Nothing is inverted and no filter is laid over the page, so pictures
and video stay as they are.

- **A colour is judged by what it is for.** The same grey is a surface, words, a line or a shadow, and each has a curve of
  its own (`curves.ts`), worked out in OKLCH: a colour keeps its hue and gets the lightness its part needs. A page's white
  becomes a soft dark grey, never black, and what stood out still does.
- **A site that is dark by itself is left alone** (`ground.ts`), and is told the reader likes dark first, so a site with
  two looks shows its own.
- **Words are checked where they are seen** (`contrast.ts`). What a page draws under its words may be a picture or a
  gradient, so words on screen are held against what is really behind them, and only those that cannot be read change.
- **A small dark shape is kept a shape** (`shapes.ts`). A black header may stay black; a black button on a white page would
  be words on nothing. Each rule keeps what its background was beside what it is, so any element can say, pointed at or
  switched on too, and one that no longer stands out is lifted.
- **A variable is followed to its uses** (`variables.ts`). `--brand` may paint a button and also write a link; each use gets
  its own.
- **A colour on its way counts as there** (`fades.ts`). Sites fade their colours, and a page read halfway through turning
  dark is still a light one. Our own turn ends every such fade at once, so no words wait in the dark for their colour.
- **Turning it off puts each colour back** and leaves nothing on the page, so a toggle needs no reload.

## Adverts

Which requests are stopped is the app's to decide. Here is the rest of what a filter list says: selectors to hide
(`hiding.ts`), rules no selector can say, such as "the box three above the word Sponsored" (`procedural.ts`), and two sets
of texts the build writes to `page/blocker.json`:

- **Scriptlets** (listed in `scriptlets.ts`, written in `scriptlets/`) switch a site's advert code off from inside its own
  world. Each is one function that reaches for nothing but its arguments and the helpers it names, because it is handed
  over as text: an import would not be there.
- **Stand-ins** (`standIns.ts`) are answered in place of a stopped library, so a site's own code goes on.

Both go by the names uBlock Origin gave them, since the lists do, and both are written here from what those names are
documented to do. The scriptlets a list has to be trusted for (`trusted-…`) are left out on purpose: they would let whoever
writes the list run code on a page.

## Conventions & gotchas

- The page shares its document with this script and must not notice it. Nothing is put on `window`, and what goes into the
  document is a constructed stylesheet, or a `<style>` where a page's shadow is closed.
- WebKitGTK's page process can crash in a view transition, so there the page turns at once and does not fade.
- A window may outlive its document. A frame's page can take over the window of the empty one before it, with this script
  still in it, and nothing runs the script again: `page.ts` looks for that and begins anew. What is kept for a document
  asks whether it is still the one shown before it writes to it, or cancels a frame, whose numbers begin again.
- A document may outlive its listeners: `document.open` drops them all, so `listen` puts them back.
- A closed shadow root cannot be read, so what is drawn in one stays as it is. Cloudflare's Turnstile does where its site
  asks for its light look by name, and follows the page where it does not.
- A frame hears a new choice from its page, and is answered by the app itself.
- Tests run in jsdom, which lays nothing out. How a page looks is judged by eye, in the real app.

## Key files

- [src/page.ts](src/page.ts) — the entry: what is said to the app, asked of it and heard from it.
- [src/settings.ts](src/settings.ts) — the words both sides use, and which site a frame counts as.
- [src/dark/engine.ts](src/dark/engine.ts) — the dark page from start to stop: which sheets, when again, what is judged.
- [src/dark/curves.ts](src/dark/curves.ts) — what becomes of a colour, by what it is for.
- [src/blocker/scriptlets.ts](src/blocker/scriptlets.ts) — what a filter list may run on a page, and with which helpers.
- [src/blocker/hiding.ts](src/blocker/hiding.ts) — what it may take out of sight.
