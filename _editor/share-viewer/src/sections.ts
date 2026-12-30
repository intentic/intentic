// A link to a section of the text it stands in (`[Details](#details)`), in a shared Markdown file or a conversation. The
// page follows it, never the browser: the address bar's fragment is the link's key, and a section's name put in its place
// leaves an address that opens nothing once it is reloaded, bookmarked or passed on.

// A heading's name in such a link, as GitHub makes it, which is what most Markdown is written for.
const nameOf = (heading: string): string =>
    heading
        .trim()
        .toLowerCase()
        .replaceAll(/[^\p{L}\p{M}\p{N}\s_-]/gu, ``)
        .replaceAll(/\s/gu, `-`);

const decoded = (name: string): string => {
    try {
        return decodeURIComponent(name);
    } catch {
        // a malformed escape is looked for as it is written.
        return name;
    }
};

export const followSection = (event: MouseEvent): void => {
    const link = event.target instanceof Element ? event.target.closest(`a[href^="#"]`) : null;
    if (link === null) {
        return;
    }
    event.preventDefault();
    const name = decoded(link.getAttribute(`href`)?.slice(1) ?? ``);
    // Its own text only: every answer of a conversation is one, and two may have a heading of the same name.
    const text = link.closest(`.md-prose`);
    const anchors = [...(text?.querySelectorAll(`[id], a[name]`) ?? [])];
    const headings = [...(text?.querySelectorAll(`h1, h2, h3, h4, h5, h6`) ?? [])];
    const section =
        anchors.find((anchor) => anchor.id === name || anchor.getAttribute(`name`) === name) ??
        headings.find((heading) => nameOf(heading.textContent ?? ``) === name.toLowerCase());
    section?.scrollIntoView();
};
