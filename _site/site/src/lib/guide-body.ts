import { githubUrl } from "@intentic/site-content/site";

// A guide (docs/guide/<id>.md) as the docs page shows it: its title and first sentence are the page's own heading and
// lead, a link to the guide beside it is a link to that guide's page, and one to a file of the repository is that file
// on GitHub.
export function guideBody(html: string): string {
    return html
        .replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>\s*/, "")
        .replace(/^<p>([\s\S]*?)<\/p>\s*/, (_whole, paragraph: string) => {
            // Only the first sentence is the lead (intentic-docs `leadSentence`, which ends one where a capital follows);
            // what comes after it in the paragraph is said nowhere else.
            const rest = /[.!?]\s+((?:<[^>]+>)*[A-Z(][\s\S]*)$/.exec(paragraph)?.[1];
            return rest === undefined ? "" : `<p>${rest}</p>\n`;
        })
        .replace(/href="([a-z0-9-]+)\.md(#[^"]*)?"/g, (_whole, id: string, hash: string | undefined) => `href="/docs/${id}/${hash ?? ""}"`)
        .replace(/href="\.\.\/\.\.\/([^"]+)"/g, (_whole, path: string) => `href="${githubUrl}/blob/main/${path}"`);
}
