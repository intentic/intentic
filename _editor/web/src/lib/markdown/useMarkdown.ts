import type { NamedArtifact } from "@intentic/sandbox-contract/text/files/row-artifacts";
import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from "vue";
import { fileRefTree } from "../files/fileRefs";
import { agentScope } from "../../app/workspaceScope";
import type { ScopedPicture } from "./markdownImages";
import { namedPicturesOf } from "./namedPictures";
import { createStreamingMarkdown, type ParsedMarkdown, parseMarkdownParts, type RenderedMarkdown, renderParsedMarkdown } from "./renderMarkdown";

// Single markdown entry point for chat surfaces, returning a list of parts (rendered prose, figure data). Streaming
// text uses the settled/tail split so finished runs stay byte-identical and Vue skips patching; finished text renders
// whole-message instead, since a live split would leave its last block unhighlighted.
// `agent` is whose workspace copy this prose is about; the conversation's own id when it runs isolated.

// FINISHED PROSE IS PARSED ONCE PER WINDOW, NOT ONCE PER MOUNT. A message's parse (marked, DOMPurify, the file-link walk,
// an innerHTML round trip) was held only by the component showing it, so every reopening of a chat, every phone tab
// switch and every older page parsed every message again. Held here by its words and whose workspace they are about, and
// only while the workspace tree its file links resolved against still stands: a tree that loads or changes re-links
// the next render, as a remount always did. The parse is immutable (code blocks stay placeholders until render), so
// every surface showing the same words can share one.
//
// A picture the words name by file (`![shot](/work/shots/a.png)`) is drawn from the picture cache `picture` reads, so a
// parse holds whatever each was drawn as: a placeholder while it was on its way, an address the cache may since have let
// go. It stands only while every one of them would be drawn the same now; asking again on each hit is also what wakes the
// surface's computed when one lands.
const CACHED_PARSES = 400;
const parses = new Map<
    string,
    { readonly tree: unknown; readonly named: unknown; readonly drawn: ReadonlyMap<string, string | null | undefined>; readonly parsed: ParsedMarkdown }
>();

export const cachedParse = (source: string, agent: string | undefined, picture?: ScopedPicture, artifacts?: readonly NamedArtifact[]): ParsedMarkdown => {
    // What the words are known to name is part of what they are: a turn's names land once it has settled.
    const names = (artifacts ?? []).map(({ name, path }) => `${name}\u0001${path}`).join(`\u0001`);
    const key = `${agent ?? ``}\u0000${picture === undefined ? `` : `p`}\u0000${names}\u0000${source}`;
    const scope = agentScope(agent);
    // The tree of the copy these words are about, which is the one their file links resolved against.
    const tree = fileRefTree(scope);
    // And the pictures its tools showed, which a bare file name in it links to (namedPictures.ts).
    const named = namedPicturesOf(agent);
    const hit = parses.get(key);
    if (hit !== undefined && hit.tree === tree && hit.named === named && [...hit.drawn].every(([path, was]) => picture?.(scope, path) === was)) {
        // Least recently used goes first: a hit moves to the back.
        parses.delete(key);
        parses.set(key, hit);
        return hit.parsed;
    }
    const drawn = new Map<string, string | null | undefined>();
    const draw =
        picture === undefined
            ? undefined
            : (path: string): string | null | undefined => {
                  const answer = picture(scope, path);
                  drawn.set(path, answer);
                  return answer;
              };
    const parsed = parseMarkdownParts(source, agent, draw, artifacts);
    parses.set(key, { tree, named, drawn, parsed });
    if (parses.size > CACHED_PARSES) {
        const oldest = parses.keys().next().value;
        if (oldest !== undefined) {
            parses.delete(oldest);
        }
    }
    return parsed;
};

// `picture` draws the pictures the words name by file (markdownImages.ts' prosePicturePath); without it they are left as
// written. It lives above this layer (the workspace's picture cache), so the surface hands it in. `artifacts` is what the
// finished words are known to name (TranscriptRow.artifacts).
export const useMarkdown = (
    source: MaybeRefOrGetter<string>,
    streaming: MaybeRefOrGetter<boolean>,
    agent?: MaybeRefOrGetter<string | undefined>,
    picture?: ScopedPicture,
    artifacts?: MaybeRefOrGetter<readonly NamedArtifact[] | undefined>,
): ComputedRef<RenderedMarkdown> => {
    // Held for the caller's lifetime so a message keeps its boundary; unused cost when the text never streams.
    const stream = createStreamingMarkdown(() => toValue(agent), picture);
    // Finished text parses once per source; a highlight landing or a copy press anywhere re-runs only the render.
    const parsed = computed(() => (toValue(streaming) ? undefined : cachedParse(toValue(source), toValue(agent), picture, toValue(artifacts))));
    return computed(() => {
        const whole = parsed.value;
        return whole === undefined ? stream.render(toValue(source)) : renderParsedMarkdown(whole);
    });
};
