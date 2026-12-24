import { dirname } from "node:path";
import type { Context } from "hono";
import type { AppEnv } from "../../../app-env.js";
import { callerFence } from "../../../areas/area-scope.js";
import type { Services } from "../../../composition.js";
import { defineRawRoutes } from "../../../http/raw-route-server.js";
import { scopedFileTarget } from "../../../workspace/files/workspace-bytes.routes.js";
import { heldTag } from "../../../workspace/files/workspace-preview.js";
import { isPagePictureSize, pagePicture } from "./page-picture.js";

// GET /pages/picture: a web page file as a picture of its first screen (page-picture.ts), read in whichever copy the
// query names (`agent`, or `branch` with `repo`) as the workspace's own byte routes read a file. Not an error route: a
// page with nothing to draw answers 404 and the chat keeps the glyph it was already showing.

export type PagePictureRoutesDeps = Pick<Services, "workspaceScope" | "areas" | "agents" | "workspace">;

const isWebPage = (path: string): boolean => /\.x?html?$/iu.test(path);

const servePagePicture =
    (services: PagePictureRoutesDeps) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const path = c.req.query("path");
        const size = c.req.query("size") ?? "strip";
        const appearance = c.req.query("appearance") ?? "dark";
        if (path === undefined || !isPagePictureSize(size) || (appearance !== "dark" && appearance !== "light")) {
            return c.json({ error: "invalid picture" }, 400);
        }
        // A page carries whatever files it names from anywhere in the workspace, so somebody held to some folders of it is
        // told there is none rather than shown what lies outside them.
        if (callerFence(await services.areas.list(), c.get("identity")) !== undefined) {
            return c.json({ error: "not found" }, 404);
        }
        const scoped = await scopedFileTarget(services, path, c);
        if ("error" in scoped) {
            return c.json({ error: scoped.error }, scoped.status);
        }
        const { target } = scoped;
        if (!isWebPage(target)) {
            return c.json({ error: "not a web page" }, 415);
        }
        // The copy the page was found in, which its own files are read from too; a file that copy lacks is the shared tree's.
        const copy = target.endsWith(`/${path}`) ? target.slice(0, -(path.length + 1)) : dirname(target);
        const drawn = await pagePicture({ root: services.workspace.root, target, roots: [copy, services.workspace.root], appearance }, size);
        if (drawn === undefined) {
            return c.json({ error: "not found" }, 404);
        }
        const headers = { ETag: `"${drawn.etag}"`, "Cache-Control": "private, no-cache" };
        if (heldTag(c, headers.ETag)) {
            return c.body(null, 304, headers);
        }
        return c.body(new Uint8Array(drawn.bytes), 200, { ...headers, "Content-Type": drawn.type, "Content-Length": String(drawn.bytes.byteLength) });
    };

export const pagePictureRawRoutes = defineRawRoutes((services: PagePictureRoutesDeps) => ({
    "GET /pages/picture": servePagePicture(services),
}));
