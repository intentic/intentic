import { errorMessage } from "@intentic/base/errors";
import { PAGE_TITLE_MAX } from "@intentic/sandbox-contract/events/requests";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { appDataScript } from "@intentic/sandbox-contract/text/document-app";
import { documentDataScript, documentFaults, type TypedDocument, TypedDocumentSchema } from "@intentic/sandbox-contract/text/typed-document";
import { z } from "zod";
import { sdk } from "../../engines/claude-sdk.js";
import { inWorktree } from "../../workload/worktree-paths.js";
import { readAppModule } from "./document-app.js";
import { documentHtml, filedDocument } from "./document-html.js";
import { carryPage } from "./page-assets.js";
import { SHOW_DOCUMENT_TOOL } from "./page-names.js";
import { PageNotFoundError, publishPage } from "./page-store.js";
import { carriedNotes, type PageToolsDeps, readShownFile, withheldFrom } from "./page-tools.js";

// THE AGENT'S WAY TO ANSWER WITH PARTS (`show_document`): figures, charts, tables and words said as data, which the
// reader's app draws with its own controls, in the chat and in a tab of its own. It is filed as a page is, so a redraw, a
// share and a runner's relay treat it as one; what differs is that nothing of it is a program.

const DESCRIPTION =
    'Show a document made of typed parts, drawn by the reader\'s own app in the chat and in a tab of its own: Markdown text, figures, charts, sortable tables, steps, graphs. It holds no HTML, style or script. Give the parts, or the path of a JSON file holding { "parts": [...] }.';

/* The shapes as one line and not as a schema: a schema says every part again inside each part that holds others, and all of it
   opens every turn of a loop with no tool search (prompt/window/harness-floors.ts), whether it shows anything or not. What
   is given is held to the schema as it comes in, and what is wrong is said. The test beside this holds the line to it. */
export const PARTS_DESCRIPTION = [
    "Each one of:",
    "{kind:text,markdown}",
    "{kind:stats,items:[{label,value:string,note?,tone?:good|warning|bad}]}",
    "{kind:bars,title?,items:[{label,value:number,display?}]}",
    "{kind:lines,title?,unit?,x:[string],series:[{name,values:[number|null]}]}",
    "{kind:table,title?,columns:[{name,unit?}],rows:[[string|number|null]]}",
    "{kind:facts,items:[{name,value}]}",
    "{kind:steps,items:[{title,state:done|doing|todo|failed,note?}]}",
    "{kind:notice,tone:info|good|warning|bad,text}",
    "{kind:picture,src:path,alt,caption?}",
    "{kind:graph,title?,direction?:LR|TB,nodes:[{id,label,note?}],edges:[{from,to,dashed?}]}",
    "{kind:actions,items:[{label,says}]}, says going to the reader's message box on a press",
    "{kind:columns,columns:[[part]]} and {kind:fold,title,open?,parts:[part]}, of the others",
].join("\n");

const APP_DESCRIPTION =
    "Makes the document interactive: a WebAssembly module handed each press and entry, answering with the parts to draw. Read references/document-apps.md of the `intentic` skill first.";

const refused = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

const documentOf = async (
    args: { readonly parts?: readonly unknown[] | undefined; readonly path?: string | undefined },
    deps: PageToolsDeps,
): Promise<{ readonly document: TypedDocument; readonly baseDir: string } | { readonly refused: string }> => {
    if ((args.parts === undefined) === (args.path === undefined)) {
        return { refused: "Give the document either as `parts` or as a `path` to a JSON file, exactly one of the two." };
    }
    if (args.parts !== undefined) {
        const parsed = TypedDocumentSchema.safeParse({ parts: args.parts });
        return parsed.success ? { document: parsed.data, baseDir: inWorktree(deps.cwd, deps.placement) } : { refused: z.prettifyError(parsed.error) };
    }
    const read = await readShownFile(args.path!, deps);
    if ("refused" in read) {
        return read;
    }
    try {
        const parsed = TypedDocumentSchema.safeParse(JSON.parse(read.text));
        return parsed.success
            ? { document: parsed.data, baseDir: read.baseDir }
            : { refused: `${args.path} is not a document: ${z.prettifyError(parsed.error)}` };
    } catch (error) {
        return { refused: `${args.path} is not JSON: ${errorMessage(error)}` };
    }
};

export const showDocumentTool = (deps: PageToolsDeps) =>
    sdk().tool(
        SHOW_DOCUMENT_TOOL,
        DESCRIPTION,
        {
            title: z.string().min(1).max(PAGE_TITLE_MAX).describe("A short name for the document."),
            parts: z
                .array(z.looseObject({ kind: z.string() }))
                .optional()
                .describe(PARTS_DESCRIPTION),
            path: z.string().min(1).optional().describe("Instead of `parts`: a JSON file, shown as it is now."),
            replaces: z.string().min(1).optional().describe("The id of a document you showed, to draw this one in its place."),
            app: z
                .object({
                    module: z.string().min(1).describe("The .wasm file."),
                    needs: z
                        .array(z.record(z.string(), z.string()))
                        .optional()
                        .describe(
                            "Every file and site it asks for, one by one: {read:path}, {write:path} or {site:https://…}. The reader allows each.",
                        ),
                })
                .optional()
                .describe(APP_DESCRIPTION),
        },
        async (args) => {
            const given = await documentOf(args, deps);
            if ("refused" in given) {
                return refused(given.refused);
            }
            const faults = documentFaults(given.document);
            if (faults.length > 0) {
                return refused(["The document was NOT shown:", ...faults.map((fault) => `- ${fault}`)].join("\n"));
            }
            const program = args.app === undefined ? undefined : await readAppModule(args.app, deps);
            if (program !== undefined && "refused" in program) {
                return refused(`The document was NOT shown: ${program.refused}`);
            }
            const carried = await carryPage(documentHtml(args.title, given.document), {
                baseDir: given.baseDir,
                roots: [deps.workspaceRoot, ...(deps.placement === undefined ? [] : [deps.placement.worktree]), "/tmp"],
                mapPath: (path) => inWorktree(path, deps.placement),
                withheld: withheldFrom(deps),
            });
            try {
                const page = await publishPage({
                    workspaceRoot: deps.workspaceRoot,
                    conversationId: deps.conversationId,
                    title: args.title,
                    // After what carrying read, which would take a path said in a part for one the page draws.
                    html: `${carried.html}${documentDataScript(filedDocument(given.document))}${program === undefined ? "" : appDataScript(program.app)}`,
                    document: true,
                    replaces: args.replaces,
                });
                deps.push({ kind: "page", page });
                const said = [
                    `Shown to the user as "${page.title}" (id "${page.id}"${page.revision === undefined ? "" : `, redraw ${page.revision}`}). ` +
                        `A subsequent show_document call replaces it with replaces: "${page.id}".`,
                    ...carriedNotes(carried),
                ];
                return { content: [{ type: "text", text: said.join("\n\n") }] };
            } catch (error) {
                if (error instanceof PageNotFoundError) {
                    return refused(error.message);
                }
                throw error;
            }
        },
        { annotations: toolAnnotations("read") },
    );
