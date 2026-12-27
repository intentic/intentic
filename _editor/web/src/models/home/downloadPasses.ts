import type { SandboxSummary } from "@intentic/api-contract";
import { errorMessage } from "@intentic/base/errors";
import type { WebextPairing } from "@intentic/sandbox-contract/protocol/doors/webext-links";
import { procedurePath } from "@intentic/sandbox-contract/protocol/routes";
import { WebExtDownloadPassSchema } from "@intentic/sandbox-contract/schemas/webext";
import { onScopeDispose } from "vue";
import { answerDesktopSends, type DesktopSendRefusal } from "../../app/environments/presence/desktopSends";
import { loadContract } from "../../client/sandbox/daemon/contract";
import { sandboxJsonAt } from "../../client/sandbox/sandboxClient";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { useSandbox } from "../../client/sandbox/useSandbox";

const passOf = async (sandbox: string, upload: string): Promise<WebextPairing | DesktopSendRefusal> => {
    try {
        const { sandboxes, list } = useSandbox();
        const row = ({ id }: SandboxSummary): boolean => id === sandbox;
        // A page the app opened for this has not read its list yet.
        const box = sandboxes.value.find(row) ?? (await list()).find(row);
        if (box === undefined || box.daemonUrl === null) {
            return {};
        }
        const path = procedurePath((await loadContract()).sandboxContract.peers.passDownload);
        const { pass } = await sandboxJsonAt(sandbox, path, WebExtDownloadPassSchema, {
            method: `POST`,
            headers: { "content-type": `application/json` },
            body: JSON.stringify({ upload }),
        });
        return { url: box.daemonUrl, token: pass, name: box.name };
    } catch (error) {
        return error instanceof SandboxHttpError ? { status: error.status, said: errorMessage(error) } : {};
    }
};

/** Has a sandbox of the person's take a download from Intentic Browser, whenever the app asks; for as long as the window stands. */
export const startDownloadPasses = (): void => {
    onScopeDispose(answerDesktopSends(({ sandbox, upload }) => passOf(sandbox, upload)));
};
