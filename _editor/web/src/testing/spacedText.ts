/** What an element says with its parts spaced apart, as the gap between them draws it: `textContent` runs them together. */
export const spacedText = (element: Element | null): string => {
    const words: string[] = [];
    const walker = document.createTreeWalker(element!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() !== null) {
        words.push(walker.currentNode.textContent ?? ``);
    }
    return words.join(` `).replaceAll(/\s+/gu, ` `).trim();
};
