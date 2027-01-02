# @intentic/page-looks

The scripts the desktop app's browser runs on every web page. One shows light sites in the dark, takes adverts out of sight, tells sites that ask about cookies no, opens links beside the page, says when a press takes a site on without loading, reads the site's shortcuts for the browser's bar, puts the page into another language once the person asked, and tells the app how the page stands, so its tab can sleep and come back. Another keeps a site from knowing this computer again, and a small one says whether a password can be read on the page.

The Desktop app puts the built files into each page before the site's own scripts, the first in a world the page cannot see. Which requests and cookies to block is the app's job.

## Rules

- The page must not notice the script: nothing goes on `window`, and only stylesheets go into the document.
- Dark mode rewrites each colour by what it is used for. It never inverts the page or lays a filter over it. A site that is already dark is left alone.
- Each scriptlet is handed to the page as text, so it may use only its arguments and the helpers it names. An import would not be there.
- The `trusted-` scriptlets are left out: they would let whoever writes a filter list run code on a page.
- A frame can take over the window of the empty page before it, and `document.open` drops listeners. `page.ts` handles both.
- A box is closed only when it is empty and an advert's, and it opens again when something comes into it. A gap costs less than a missing piece of the page.
- What watches a page's changes (`src/blocker/hiding.ts`) runs at every one of them, and each element touched from this world costs far more than from the page's own. Ask the document for many at once, and leave alone what was built and taken out again.
- How a page stands is scroll, what was typed, and what its site kept for the tab. Passwords, card numbers and one-time codes are never among it.
- What is translated goes to the app as text and comes back as text. `marks.ts` reads the marks by hand, so nothing written in a page, or made of it, becomes an element. The page's own elements move with their words, and all of it can be taken back.
- What is in sight is translated first, a few lines at a time. Code, what is typed, `translate="no"` and what is in a third language stay. Frames, closed shadow roots and the page's title are not translated.
- A site that asks about cookies is told no, never yes. Its notice is only covered until then: a notice kept from loading is never answered.
- The disguise runs in the page's own world. A site is told the same each time and another site something else, never more than the computer has, and a flat colour or silence reads as it is.
- Tests run in jsdom, which lays nothing out. Judge looks in the real app.

## Key files

- [src/page.ts](src/page.ts): the entry, and the talk with the app.
- [src/dark/engine.ts](src/dark/engine.ts): the dark page from start to stop.
- [src/dark/curves.ts](src/dark/curves.ts): what a colour becomes.
- [src/blocker/scriptlets.ts](src/blocker/scriptlets.ts): what a filter list may run.
- [src/blocker/came.ts](src/blocker/came.ts): what came into a page by its changes, each piece once.
- [src/blocker/names.ts](src/blocker/names.ts): the classes and ids the lists are asked about, each once.
- [src/blocker/leftovers.ts](src/blocker/leftovers.ts): the empty boxes adverts leave, and when they may be closed.
- [src/consent/refusing.ts](src/consent/refusing.ts): how a site is told no, by the rules of DuckDuckGo's `autoconsent`.
- [src/translate/translating.ts](src/translate/translating.ts): a page in another language, from the first line to the original again.
- [src/translate/lines.ts](src/translate/lines.ts): what of a page is translated together, and what stays.
- [src/bar/shortcuts.ts](src/bar/shortcuts.ts): the shortcuts a site's manifest names.
- [src/disguise/disguise.ts](src/disguise/disguise.ts): what a site is told of the computer, and how that is taken back.
- [src/moves.ts](src/moves.ts): a press a site takes for itself, until what it leads to is there.
- [src/hidden/picker.ts](src/hidden/picker.ts): picking what to hide on a page, and [src/hidden/naming.ts](src/hidden/naming.ts): how that is found again.
- [src/playing/playing.ts](src/playing/playing.ts): what plays on a page, and when a track broke off by itself.
- [src/playing/small.ts](src/playing/small.ts): which video goes on in a small window.
- [src/shown/shown.ts](src/shown/shown.ts): whether a password can be read. Intentic OS keeps no picture of the screen meanwhile.
- [src/stands/standing.ts](src/stands/standing.ts): how a page stands, and how it is put back.
