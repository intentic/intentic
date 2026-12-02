// The raw client first: it loads the session and storage modules in the order the rest of the editor does, where
// reaching sandboxAuthFetch first entered their import cycle from the other side (composerDrafts read activeSandboxId
// before activeSandbox.ts had run).
import { sandboxError } from "../sandboxClient";
import { sandboxAuthenticatedFetch, SandboxUnaddressedError } from "../sandboxAuthFetch";
import { currentSandboxTarget, targetFor } from "../sandboxTarget";

// A raw answer whose body the caller reads as it arrives (a camera's live MJPEG preview, models/sandbox/camera/), on
// sandbox `at` or the active one, under the reader's own session there. Only its headers are held to the client's
// deadline, since the body then runs for as long as the caller reads it; a refusal is thrown in the daemon's words, as
// sandboxBlob's is. Kept with the window's other long-lived streams rather than in the raw client itself, which nearly
// every file of the editor imports.
export async function sandboxStream(path: string, init?: RequestInit, at?: string): Promise<Response> {
    const target = at === undefined ? currentSandboxTarget() : targetFor(at);
    if (target === undefined) {
        throw new SandboxUnaddressedError();
    }
    const response = await sandboxAuthenticatedFetch(new Request(`${target.base}${path}`, init), target, { deadline: true });
    if (!response.ok) {
        throw await sandboxError(response, at === undefined ? { method: init?.method ?? `GET`, path } : undefined);
    }
    return response;
}
