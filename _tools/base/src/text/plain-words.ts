// Markdown read as plain words, for the places that hold one paragraph and draw no markup: a notification, a chat's last
// line. Fences are dropped, headings, quotes, list markers, emphasis, inline code and links reduced to their text, and
// every run of whitespace to one space.
export const plainWords = (markdown: string): string =>
    markdown
        .replace(/```[\s\S]*?(```|$)/gu, " ")
        .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gmu, "")
        .replace(/(\*\*|__|\*|_|~~|`)/gu, "")
        .replace(/\s+/gu, " ")
        .trim();
