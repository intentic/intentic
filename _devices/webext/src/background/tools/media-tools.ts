import { aimedAt, giveTo, inputFor, megabytes, stemOfUrl } from "@intentic/browser/files";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { type Collected, collectFromSandbox, WEBEXT_UPLOAD_TOOL } from "@intentic/sandbox-contract/webext";
// Named imports, as in mcp.ts: the `z` namespace would keep zod's locales in the bundle.
import { number, object, string } from "zod";
import { askPerson } from "../asking.js";
import { needsConfirm, RefusedError } from "../policy.js";
import { type SandboxKey, store } from "../store.js";
import { filesPage, saveMediaFromTab } from "./media.js";
import { announce, snapshot } from "./page.js";
import { type TargetTab, targetTab } from "./tab-access.js";

// The agent's two tools for files: `save_media` brings a picture, video or file it sees on a page into the sandbox, and
// `upload_file` puts a sandbox file into a page's file input. Bytes never ride a tool answer either way (media.ts).

// How long the person has to answer where the card has every action asked about; unanswered is no, as for every question here.
const CONFIRM_TIMEOUT_MS = 120_000;

const required = string().min(1);
const tab = number().int().optional().describe("Which tab, from `tabs`. Omit for your own tab, the one `open` loaded.");

// The tab for a save by url, with why it needs act when only read is allowed.
const actingTab = async (from: SandboxKey, tabId: number | undefined): Promise<TargetTab> => {
    try {
        return await targetTab(from, "act", tabId);
    } catch (error) {
        if (error instanceof RefusedError) {
            throw new RefusedError(
                `${error.message} Saving by url needs act on the site, since the address is fetched with its sign-in; to keep what the page shows, save it by its ref, which needs only read.`,
            );
        }
        throw error;
    }
};

const saveMedia = async (from: SandboxKey, what: { readonly ref: string | undefined; readonly url: string | undefined; readonly name: string | undefined }, tabId?: number): Promise<string> => {
    // A ref saves what the page already shows, so reading is enough. An address is fetched with the site's own sign-in
    // and could be any of its answers, not just one on screen: that is acting on the site, and keptFromAddress
    // (@intentic/browser's files.ts) narrows what it may bring in.
    const target = what.ref === undefined ? await actingTab(from, tabId) : await targetTab(from, "read", tabId);
    const { url: address, label } = await aimedAt(filesPage(target.id), what, target.url);
    const saved = await saveMediaFromTab(from, target.id, address, what.name ?? (label || stemOfUrl(address)), { pointedAt: what.ref !== undefined });
    announce(target.id, `The agent saved a file from this page to its sandbox`);
    return `Saved ${megabytes(saved.bytes)} (${saved.mimeType}) to ${saved.path}. It is a file in your sandbox now: read it from that path.`;
};

// The file for `ticket`, from the sandbox that minted it (the one whose socket the call came over), on this browser's
// own token; or the sandbox's own sentence why not. The ChatGPT kit collects its attachments through it too.
export const collectFile = async (from: SandboxKey, ticket: string): Promise<Collected> => {
    const sandbox = await store.sandbox(from);
    if (sandbox === undefined) {
        throw new RefusedError(`This browser is not paired with a sandbox any more.`);
    }
    const collected = await collectFromSandbox(sandbox, ticket);
    if (!collected.ok) {
        throw new RefusedError(collected.message);
    }
    return collected.file;
};

// A sandbox file into a page's file input. The daemon added `ticket` to this call on its way here, having checked the
// file is on the sandbox's artifacts shelf. The person is asked, with the file's name and size, only where the card has
// every action asked about (2026-12-26; every time until then): on a site they let the agent act on it can type
// whatever a file holds unasked, so a file is no more than that, and the card says which actions are asked about.
const uploadFile = async (from: SandboxKey, ref: string, ticket: string | undefined, tabId?: number): Promise<string> => {
    if (ticket === undefined) {
        throw new RefusedError(`This browser takes a file only through its sandbox, which adds a ticket to the call on its way here. Call upload_file through your sandbox's mount of this browser.`);
    }
    const target = await targetTab(from, "act", tabId);
    const file = await collectFile(from, ticket);
    const page = filesPage(target.id);
    const pin = await inputFor(page, ref, file);
    const { origin, host } = new URL(target.url);
    const what = `give ${host} the file “${file.name}” (${megabytes(file.data.byteLength)}) from its sandbox`;
    if (needsConfirm(await store.scopes(from), false) && !(await askPerson(from, target, `Your agent wants to ${what}. Allow it?`, CONFIRM_TIMEOUT_MS))) {
        throw new RefusedError(`The person said no (or did not answer) to: ${what}. Do not try another way round it; ask them what they would prefer.`);
    }
    // Checked again, minutes later where they were asked: the tab may have been paused, narrowed to reading, or moved to another site.
    const now = await targetTab(from, "act", target.id);
    if (new URL(now.url).origin !== origin) {
        throw new RefusedError(`The page moved to another site meanwhile, so nothing was attached.`);
    }
    await giveTo(page, pin, file);
    announce(target.id, `The agent attached “${file.name}” from its sandbox`);
    return `Attached “${file.name}” (${megabytes(file.data.byteLength)}) to the file input on ${host}. The page may still need you to send or submit it.\n\n${await snapshot(from, target.id)}`;
};

export const MEDIA_TOOLS: readonly McpTool<SandboxKey>[] = [
    tool({
        name: "save_media",
        description:
            "Save a picture, video, sound or file you see on a page into your sandbox, and answer with the path to read it from. Aim at it by `ref` (an img or video line from a snapshot, or the button or link that shows it) or give its `url`; exactly one of the two. The page's own sign-in is used, so a picture only the person can see comes too. A `url` needs act on the site and brings in only a picture, video, sound, document, archive or a file the site serves as a download; a `ref` needs only read. Up to 50 MB.",
        // Writes a file into the sandbox; nothing on the page changes.
        effect: "write",
        input: object({
            ref: required.optional().describe("The [e…] ref of the picture, video, link or button that shows it."),
            url: required.optional().describe("The file's address instead of a ref: http(s), blob: or data:. A relative one is the page's. Needs act on the site."),
            name: string().max(80).optional().describe("A name for the file in the sandbox, without extension. Defaults to what the page calls it."),
            tab,
        }).refine((args) => (args.ref === undefined) !== (args.url === undefined), {
            error: `Say what to save: a "ref" from a snapshot, or a "url", not both.`,
            path: ["ref"],
        }),
        run: async ({ ref, url, name, tab: id }, from) =>
            textResult(await saveMedia(from, { ref, url, name }, id)),
    }),
    tool({
        name: WEBEXT_UPLOAD_TOOL,
        description:
            "Put a file from your sandbox into a page's file input, as if the person had chosen it: to attach a picture to a chat or a form. `ref` is the file input, or the button that opens the file chooser. The file must be on your sandbox's artifacts shelf (.intentic/records/artifacts/, chat attachments included): copy it there first. It attaches only: sending is your next step.",
        // A sandbox file reaches a website, and nothing takes it back.
        effect: "destructive",
        input: object({
            ref: required.describe("The file input's [e…] ref, or the button that opens the file chooser."),
            path: required.describe("The file in your sandbox, e.g. /work/.intentic/records/artifacts/chrome/frame.png."),
            tab,
            ticket: string().optional().describe("Leave this out: your sandbox adds it on the way."),
        }),
        run: async ({ ref, ticket, tab: id }, from) => textResult(await uploadFile(from, ref, ticket, id)),
    }),
];
