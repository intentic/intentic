import {
    createStreamingMarkdown as createEngineStream,
    type MarkdownDecorator,
    type MarkdownPart,
    type ParsedMarkdown,
    parseMarkdownParts as parseEngineParts,
    renderMarkdown as renderEngine,
    renderMarkdownParts as renderEngineParts,
    type RenderedMarkdown,
    type StreamingMarkdown,
} from "@intentic/ui/markdown";
import { agentScope, type ViewScope } from "../../app/workspaceScope";
import type { NamedArtifact } from "@intentic/sandbox-contract/text/files/row-artifacts";
import { artifactsByName, linkifyFileRefs } from "./markdownFileLinks";
import { type DrawPicture, resolvePictures, resolveProsePictures, type ScopedPicture } from "./markdownImages";

// App's markdown entry point: the shared design-system engine plus file-path linking, added here as a decorator so
// route knowledge stays out of the design system. Every call site imports from here, so no surface can render prose
// without its file links.

export { markdownParseCount, renderParsedMarkdown, settledEnd } from "@intentic/ui/markdown";
export type { MarkdownPart, ParsedMarkdown, RenderedMarkdown, StreamingMarkdown };

// The app's file-link decorator, handed to the engine directly or as the kit's <Markdown> `decorate` prop. `dir`
// resolves a relative reference; `agent` scopes links to that conversation's workspace copy, `scope` to any copy (a
// branch the Workspace shows) and wins over it. A document with a folder
// can also draw the pictures it names relative to it (markdownImages.ts), from what `picture` answers for a workspace
// path; agent prose, which has none, draws the ones it names by container or workspace path (`/work/shots/a.png`).
// `scheme` is the app's look, which a `<picture>` offering a dark and a light version picks by. `artifacts` is what the
// words are known to name (TranscriptRow.artifacts).
export const fileLinkDecorator =
    (options?: {
        readonly dir?: string;
        readonly agent?: string;
        readonly scope?: ViewScope;
        readonly picture?: DrawPicture;
        readonly scheme?: `light` | `dark`;
        readonly artifacts?: readonly NamedArtifact[] | undefined;
    }): MarkdownDecorator =>
    (fragment) => {
        const scope = options?.scope ?? agentScope(options?.agent);
        const named = artifactsByName(options?.artifacts);
        linkifyFileRefs(fragment, options?.dir, scope, named);
        if (options?.picture === undefined) {
            return;
        }
        if (options.dir === undefined) {
            resolveProsePictures(fragment, scope, options.picture, named);
        } else {
            resolvePictures(fragment, options.dir, options.picture, options.scheme);
        }
    };

export const renderMarkdown = (source: string, agent?: string): string => renderEngine(source, fileLinkDecorator({ agent }));

// The document as the parts a surface mounts: prose runs plus the figures between them. What a chat turn renders, so a
// ```mermaid draws in the answer that wrote it, not only the file it is saved to.
export const renderMarkdownParts = (source: string, agent?: string): RenderedMarkdown => renderEngineParts(source, fileLinkDecorator({ agent }));

// renderMarkdownParts' parse alone, for a surface that holds it between renders (renderParsedMarkdown finishes it).
// `picture` draws the pictures the prose names by file, and `artifacts` says what it names, as fileLinkDecorator's do.
export const parseMarkdownParts = (source: string, agent?: string, picture?: DrawPicture, artifacts?: readonly NamedArtifact[]): ParsedMarkdown =>
    parseEngineParts(source, fileLinkDecorator({ agent, picture, artifacts }));

// One renderer per streaming message, held for its lifetime. `agent` arrives as a getter, not a value, since the
// renderer outlives any single frame and the conversation's scope can still change before its first turn; `picture`
// is asked in that same scope.
export const createStreamingMarkdown = (agent: () => string | undefined, picture?: ScopedPicture): StreamingMarkdown =>
    createEngineStream((fragment) => {
        const scope = agentScope(agent());
        fileLinkDecorator({ scope, picture: picture === undefined ? undefined : (path) => picture(scope, path) })(fragment);
    });
