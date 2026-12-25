import { PLAN_DOCUMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import { STATE_DIR } from "@intentic/sandbox-contract";
import { registerViewer, renderViewerForExtension, viewerForExtension } from "../../../../workbench/views/viewerRegistry";
import { BLOB_CONFIRM_BYTES } from "../../../../models/workspace/tree/fileType";
import { extensionHostStarted, extensionsLoaded } from "../../../../workbench/views/extensionStatuses";
import { claimOf, openAnyway, resolveOpenFile } from "../openFile";

// Order between the core's text resolver and the extensions' viewer registry, against the real registry.
const disposables: { dispose: () => void }[] = [];
const register = (id: string, extension: string, fetch: "text" | "blob" | "url" | "path", edit = false): { dispose: () => void } => {
    const registration = registerViewer({
        owner: edit ? `intentic.onlyoffice` : `intentic.viewers`,
        id,
        extensions: [extension],
        fetch,
        edit,
        component: () => Promise.reject(new Error(`never rendered in these tests`)),
    });
    disposables.push(registration);
    return registration;
};
afterEach(() => {
    extensionHostStarted.value = false;
    extensionsLoaded.value = false;
    for (const { dispose } of disposables.splice(0)) {
        dispose();
    }
});

// The surface a file opens on, a viewer's by its id.
const opens = (path: string, size: number | undefined = 1000): string => {
    const open = resolveOpenFile(path, size);
    return open.kind === `viewer` || open.kind === `large` ? `${open.kind} ${open.viewer.id}` : open.kind;
};

it.each([
    [`src/app.ts`, `code`],
    [`README.md`, `markdown`],
    [`clip.mp4`, `binary`],
    // The file API refuses these, so they are refused from the path alone; a plan document under them opens as itself.
    [`${STATE_DIR}/records/sessions/claude/projects/x.jsonl`, `locked`],
    [`${STATE_DIR}/config/capabilities.json`, `locked`],
    [`${PLAN_DOCUMENTS_DIR}/twinkly-soaring-floyd.md`, `markdown`],
])(`opens %s as %s with no viewer registered`, (path, kind) => {
    expect(opens(path)).toBe(kind);
});

// A recording opened before the viewers extension activated (a fresh load, a restored tab, a language change) went to
// the download floor and had its text derived, though a player was a second away.
it(`holds a file only a viewer could draw while extensions activate, until one registers or the pass ends`, () => {
    extensionHostStarted.value = true;
    expect([opens(`take.wav`), claimOf(`take.wav`, 1000), opens(`take.wav`, 0), opens(`src/app.ts`)]).toEqual([`pending`, `pending`, `empty`, `code`]);
    register(`media`, `wav`, `url`);
    expect([opens(`take.wav`), opens(`bundle.zip`)]).toEqual([`viewer media`, `pending`]);
    extensionsLoaded.value = true;
    expect([opens(`bundle.zip`), claimOf(`bundle.zip`, 1000)]).toEqual([`binary`, undefined]);
});

it(`gives a claimed extension to its viewer, text ones included, never an empty file, and back once it is switched off`, () => {
    const image = register(`image`, `png`, `blob`);
    register(`svg`, `svg`, `text`);
    expect([opens(`shots/Logo.PNG`), opens(`icon.svg`), opens(`logo.png`, 0)]).toEqual([`viewer image`, `viewer svg`, `empty`]);
    register(`fancy-image`, `png`, `url`);
    expect(opens(`logo.png`)).toBe(`viewer fancy-image`);
    disposables.pop()?.dispose();
    image.dispose();
    expect(opens(`logo.png`)).toBe(`binary`);
});

it(`opens the text of a drawing whose line was asked for, and leaves a viewer of bytes its file`, () => {
    register(`svg`, `svg`, `text`);
    register(`image`, `png`, `blob`);
    expect([resolveOpenFile(`icon.svg`, 1000, true).kind, claimOf(`icon.svg`, 1000, true)]).toEqual([`code`, undefined]);
    expect(resolveOpenFile(`logo.png`, 1000, true).kind).toBe(`viewer`);
});

it(`prefers an editing viewer whichever registered first, and passes it over for a surface holding bytes, not a path`, () => {
    const office = register(`office`, `docx`, `path`, true);
    expect(renderViewerForExtension(`docx`)).toBeUndefined();
    register(`docx`, `docx`, `blob`);
    expect([opens(`brief.docx`), renderViewerForExtension(`DOCX`)?.id]).toEqual([`viewer office`, `docx`]);
    office.dispose();
    expect(opens(`brief.docx`)).toBe(`viewer docx`);
});

// An office suite's desktop editor in a phone's web view was a toolbar and a sliver of the page.
it(`gives a surface nobody writes on the viewer that only reads, and the editor where nothing else draws the format`, () => {
    register(`docx`, `docx`, `blob`);
    register(`office`, `docx`, `path`, true);
    register(`legacy`, `doc`, `path`, true);
    expect([viewerForExtension(`docx`, true)?.id, viewerForExtension(`docx`)?.id]).toEqual([`docx`, `office`]);
    expect([viewerForExtension(`doc`, true)?.id, viewerForExtension(`odt`, true)]).toEqual([`legacy`, undefined]);
});

// Nothing is refused for its size: only a `blob` viewer holds the whole file in the tab, so only it waits for a word.
it(`asks before reading a huge file into the tab, once per file, and never for one that streams or opens elsewhere`, () => {
    register(`pdf`, `pdf`, `blob`);
    register(`media`, `mp4`, `url`);
    register(`office`, `xlsx`, `path`, true);
    const huge = BLOB_CONFIRM_BYTES + 1;
    expect([opens(`scan.pdf`, 30 * 1024 * 1024), opens(`film.mp4`, huge), opens(`ledger.xlsx`, huge), opens(`scan.pdf`, huge)]).toEqual([
        `viewer pdf`,
        `viewer media`,
        `viewer office`,
        `large pdf`,
    ]);
    const before = claimOf(`scan.pdf`, huge);
    openAnyway(`scan.pdf`);
    expect([opens(`scan.pdf`, huge), opens(`other.pdf`, huge)]).toEqual([`viewer pdf`, `large pdf`]);
    // The tab re-resolves on this key, so the word has to change it.
    expect(claimOf(`scan.pdf`, huge)).not.toBe(before);
    // The tree never reported a size.
    expect(resolveOpenFile(`other.pdf`, undefined).kind).toBe(`viewer`);
});
