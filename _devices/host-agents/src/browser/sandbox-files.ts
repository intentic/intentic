import { aimedAt, fetchFrom, giveTo, inputFor, keptAs, megabytes, stemOfUrl } from "@intentic/browser/files";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import {
    type Collected,
    collectFromSandbox,
    type SavedMedia,
    saveToSandbox,
    WEBEXT_MEDIA_MAX_BYTES,
    WEBEXT_UPLOAD_TOOL,
} from "@intentic/sandbox-contract/webext";
import { z } from "zod";
import { about } from "./activity.js";
import { Refused, shownSite } from "./consent.js";
import { filesPage } from "./page-files.js";
import { notAllowed, readOnly, switchedOn } from "./sandbox-consent.js";
import type { SandboxDesk } from "./sandbox-tools.js";
import { addressed, afterwards, idsIn, looking, tabNamed } from "./tools.js";

// A SANDBOX'S FILES: `save_media` brings one an agent sees on a page into its sandbox, and `upload_file` puts one of the
// sandbox's into a page. The bytes go between this process and the sandbox on requests of their own, never in a tool's
// answer, which a model reads.

const ACTS = `Saving by url needs act on the site, since the address is fetched with its sign-in; to keep what the page shows, save it by its ref, which needs only read.`;

/** The file at `address` as the page in tab `tab` gets it, in the sandbox. `pointedAt`: the page itself pointed at it. */
export const saveFrom = async (
    desk: SandboxDesk,
    at: { readonly tab: number; readonly site: string },
    file: { readonly address: string; readonly name: string; readonly pointedAt: boolean },
): Promise<SavedMedia> => {
    const fetched = await fetchFrom(filesPage(desk, at.tab, at.site), file.address, WEBEXT_MEDIA_MAX_BYTES);
    return saveBytes(desk, { data: fetched.data, mimeType: keptAs(fetched, file.pointedAt), name: file.name, source: shownSite(at.site) });
};

/** Bytes this process holds, into the sandbox. */
export const saveBytes = async (desk: SandboxDesk, file: Parameters<typeof saveToSandbox>[1]): Promise<SavedMedia> => {
    const saved = await saveToSandbox({ url: desk.sandbox, token: desk.token }, file);
    if (!saved.ok) {
        throw new Refused(saved.message);
    }
    return saved;
};

/** A sandbox's file for a ticket of its own. */
export const collect = async (desk: SandboxDesk, ticket: string): Promise<Collected> => {
    const collected = await collectFromSandbox({ url: desk.sandbox, token: desk.token }, ticket);
    if (!collected.ok) {
        throw new Refused(collected.message);
    }
    return collected.file;
};

const saveMedia = async (
    desk: SandboxDesk,
    what: { readonly ref: string | undefined; readonly url: string | undefined; readonly name: string | undefined; readonly tab: number | undefined },
): Promise<string> => {
    const look = await looking(desk);
    const tab = tabNamed(desk, look, what.tab);
    const site = await desk.consent.read(look, tab);
    about({ site });
    // An address is fetched with the site's own sign-in and could be any of its answers, not just one on screen: that is
    // acting on the site, and what is kept of it is narrower.
    if (what.ref === undefined) {
        switchedOn(desk.scopes(), [`act`]);
        if (look.sites[site] !== `act`) {
            throw new Refused(`${readOnly(site)} ${ACTS}`);
        }
    }
    const { url, label } = await aimedAt(filesPage(desk, tab.id, site), what, tab.url);
    const name = what.name ?? (label || stemOfUrl(url));
    const saved = await saveFrom(desk, { tab: tab.id, site }, { address: url, name, pointedAt: what.ref !== undefined });
    about({ what: saved.path.split(`/`).pop() ?? name });
    return `Saved ${megabytes(saved.bytes)} (${saved.mimeType}) to ${saved.path}. It is a file in your sandbox now: read it from that path.`;
};

// The daemon added `ticket` to this call on its way here, having checked the file is on the sandbox's artifacts shelf. The
// file is collected for it and the input found before the person is asked, with the file's name and size and whatever the
// switches say, and only then does it cross into the page.
const uploadFile = async (desk: SandboxDesk, ref: string, ticket: string | undefined, id: number | undefined): Promise<Record<string, unknown>> => {
    if (ticket === undefined) {
        throw new Refused(
            `This browser takes a file only through its sandbox, which adds a ticket to the call on its way here. Call upload_file through your sandbox's mount of this browser.`,
        );
    }
    const look = await looking(desk);
    const { tab, site } = addressed(tabNamed(desk, look, id));
    about({ site });
    if (look.sites[site] !== `act`) {
        throw new Refused(look.sites[site] === `read` ? readOnly(site) : notAllowed(site));
    }
    const file = await collect(desk, ticket);
    const page = filesPage(desk, tab.id, site);
    const pin = await inputFor(page, ref, file);
    const size = megabytes(file.data.byteLength);
    await desk.consent.ask(look, { site, need: `act`, deed: { kind: `upload`, what: file.name, text: size }, about: tab.url, everyTime: true });
    // Asked again now they have answered: agents may have been paused, the site taken back, or the page gone elsewhere.
    const now = await looking(desk);
    if (tabNamed(desk, now, tab.id).site !== site || now.sites[site] !== `act`) {
        throw new Refused(
            `The page moved to another site while the person was being asked, or is no longer one you may act on, so nothing was attached.`,
        );
    }
    await giveTo(page, pin, file);
    return afterwards(
        desk,
        { tab, site, open: idsIn(now) },
        `Attached “${file.name}” (${size}) to the file input on ${shownSite(site)}; the page may still need you to send or submit it`,
    );
};

const required = z.string().min(1);
const tab = z.number().int().optional().describe("Which tab, from `tabs`. Omit for the one you opened last.");

export const FILE_TOOLS: readonly McpTool<SandboxDesk>[] = [
    tool({
        name: `save_media`,
        description:
            "Save a picture, video, sound or file you see on a page into your sandbox, and answer with the path to read it from. Aim at it by `ref` (an img or video line from a snapshot, or the button or link that shows it) or give its `url`; exactly one of the two. The page's own sign-in is used, so a picture only the person can see comes too. A `url` needs act on the site and brings in only a picture, video, sound, document, archive or a file the site serves as a download; a `ref` needs only read. Up to 50 MB.",
        effect: `write`,
        input: z
            .object({
                ref: required.optional().describe("The [e…] ref of the picture, video, link or button that shows it."),
                url: required
                    .optional()
                    .describe("The file's address instead of a ref: http(s), blob: or data:. A relative one is the page's. Needs act on the site."),
                name: z
                    .string()
                    .max(80)
                    .optional()
                    .describe("A name for the file in the sandbox, without extension. Defaults to what the page calls it."),
                tab,
            })
            .refine((args) => (args.ref === undefined) !== (args.url === undefined), {
                error: `Say what to save: a "ref" from a snapshot, or a "url", not both.`,
                path: [`ref`],
            }),
        run: async ({ ref, url, name, tab: id }, desk: SandboxDesk) => textResult(await saveMedia(desk, { ref, url, name, tab: id })),
    }),
    tool({
        name: WEBEXT_UPLOAD_TOOL,
        description:
            "Put a file from your sandbox into a page's file input, as if the person had chosen it: to attach a picture to a chat or a form. `ref` is the file input, or the button that opens the file chooser. The file must be on your sandbox's artifacts shelf (.intentic/records/artifacts/, chat attachments included): copy it there first. The person is asked in their browser every time, with the file's name and size. It attaches only: sending is your next step.",
        effect: `destructive`,
        input: z.object({
            ref: required.describe("The file input's [e…] ref, or the button that opens the file chooser."),
            path: required.describe("The file in your sandbox, e.g. /work/.intentic/records/artifacts/chrome/frame.png."),
            tab,
            ticket: z.string().optional().describe("Leave this out: your sandbox adds it on the way."),
        }),
        run: async ({ ref, ticket, tab: id }, desk: SandboxDesk) => uploadFile(desk, ref, ticket, id),
    }),
];
