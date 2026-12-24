// What a web page calls itself, read off its markup: its title, else its first heading. An editor's template fills the
// title in before anybody has thought of one, and those words name nothing.
const PLACEHOLDER = /^(?:document|untitled(?: (?:document|page))?|new page|page|index|title|(?:vite|react|vue|svelte)(?:[ +]+\w+)*(?: app)?)$/iu;
const LONGEST = 160;

const said = (element: Element | null): string | undefined => {
    const words = (element?.textContent ?? ``).replace(/\s+/gu, ` `).trim();
    return words === `` || PLACEHOLDER.test(words) ? undefined : words.slice(0, LONGEST);
};

/** The page's title or first heading, or undefined for one that has neither, or only a template's. */
export const pageHeadingOf = (html: string): string | undefined => {
    const page = new DOMParser().parseFromString(html, `text/html`);
    return said(page.querySelector(`head > title`)) ?? said(page.querySelector(`h1`)) ?? said(page.querySelector(`h2`));
};
