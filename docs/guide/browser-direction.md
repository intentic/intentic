# Where Intentic's built-in browser is going

Four goals for the desktop app's browser, and where each stands. [Use Intentic Browser](intentic-browser.md) covers what you can do today.

The web hands a browser programs: a page is code that draws itself, keeps its state in memory and carries its sign-in in
a cookie. Ours should be handed content, and do the drawing, the keeping and the signing in itself.

| Today's web | What we build towards | So far |
| --- | --- | --- |
| A bundle of HTML, CSS and JavaScript | Typed parts the browser draws with its own controls | Any article can be read this way. Agents show documents and apps made of parts |
| One window with tabs in it | Every open thing is a window of one system, found by one search | A website, a sandbox and an app are each a tab. The + lists them over the page. Tabs become windows and go back. The address field finds sandboxes and every window's tabs. It is the screen of Intentic OS |
| State in a page's memory | State on this computer's disk | A sleeping tab uses no memory and comes back where it was |
| Cookies and login forms | Keys that stay in the device's hardware | Passkeys sign you in. A copied session is worth nothing, for a sandbox and for websites that offer it |

## Where we differ from the plain idea

- **Websites stay websites.** They decide what they send and how they sign people in. The web engine draws them. Typed parts
  are for our own screens, for what agents show, and for reading.
- **Our own controls, not each system's.** Windows, Linux and Intentic OS share none.

## Rules that follow from it

- A document runs no code of its site's and sends no cookie. Its parts are a closed list
  ([readingDoc.ts](../../_editor/web/src/local/browser/reading/readingDoc.ts)), so new content is a new part, never HTML let
  through.
- An app is a WebAssembly module that is given nothing. It asks for each file or site by name, and its reader allows each
  ([document-app.ts](../../_shared/sandbox-contract/src/text/document-app.ts)).
- Ask a site for Markdown before HTML. Some already answer with it.
- A tab may sleep only if it can come back as it was. When that is in doubt, it stays awake.
- Passwords and card numbers are never written down with a tab's state.

## Next

1. Session keys move from the browser's profile into the device's security chip.
2. The phone app's session is tied to a key too.
