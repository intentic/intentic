import { resolveRef } from "../frame/rewrite";

// The pictures a Markdown file in a shared folder draws (`![](img/a.png)`, `<img src="a.png">`), as paths in the set,
// so the viewer can open them before the document renders: a relative address would otherwise resolve against the
// share host and draw nothing.
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)/gu;
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/giu;

export const markdownPictures = (source: string, from: string, inSet: (path: string) => boolean): readonly string[] => {
    const refs = [...source.matchAll(MARKDOWN_IMAGE)].map((match) => match[1] ?? ``);
    refs.push(...[...source.matchAll(HTML_IMAGE)].map((match) => match[1] ?? match[2] ?? ``));
    const paths = refs.map((ref) => resolveRef(from, ref)?.path).filter((path): path is string => path !== undefined && inSet(path));
    return [...new Set(paths)];
};
