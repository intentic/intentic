import type { RawRoutes } from "@intentic/contract-serve";
import { json } from "../../../transport";
import { typeOf } from "../../workspace/rawFile";
import { rangedAnswer } from "../../workspace/served";
import { ticketedFile } from "./computerFiles.handler";

// A computer's file as an element or a download loads it (the daemon's hosts/files/computer-files.routes.ts).
export const computerFilesRoutes = {
    "GET /computer-files/raw": async ({ request, url }) => {
        const file = await ticketedFile(url.searchParams.get(`ticket`) ?? ``);
        if (file === undefined) {
            return json({ error: `this link has expired; open the file again` }, 401);
        }
        const headers = new Headers({ "Content-Type": typeOf(file.name), "Cache-Control": `no-store` });
        if (url.searchParams.has(`download`)) {
            headers.set(`Content-Disposition`, `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
        }
        return rangedAnswer(file.bytes, request, headers);
    },
} satisfies RawRoutes;
