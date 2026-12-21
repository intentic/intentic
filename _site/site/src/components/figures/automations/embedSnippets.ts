// The embed snippets the Automations shelf's recipes show (docs/visitor-chat, docs/bug-reports). Kept out of the pages'
// frontmatter because Vite's dependency scan lifts any `<script` it finds there and parses it as TypeScript.

/** The Visitor chat extension's widget (its snippet.ts), on the sandbox's own address. */
export const visitorChatSnippet = `<script src="https://<your sandbox's address>/door/intentic.visitor-chat/widget.js"
        data-automation="visitor-chat" defer></script>`;

/** The Issues extension's reporter, with the release the build came from. */
export const bugReportsSnippet = `<script src="https://<your sandbox's address>/door/intentic.issues/sdk.js"
        data-automation="bug-reports" data-release="a1b2c3d" defer></script>`;
