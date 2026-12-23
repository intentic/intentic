// A guide (docs/guide/<id>.md) as the docs page shows it: its title and first sentence are the page's own heading and
// lead, and a link to the guide beside it is a link to that guide's page.
export function guideBody(html: string): string {
    return html
        .replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>\s*/, "")
        .replace(/^<p>[\s\S]*?<\/p>\s*/, "")
        .replace(/href="([a-z0-9-]+)\.md(#[^"]*)?"/g, (_whole, id: string, hash: string | undefined) => `href="/docs/${id}/${hash ?? ""}"`);
}
