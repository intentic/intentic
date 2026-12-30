import type { ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { IconStub } from "@intentic/ui/testing";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp } from "vue";
import { ShareApiError } from "../api";
import type { ShareSession } from "../session";
import FileView from "./FileView.vue";

let app: App | undefined;

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// A Markdown file is read before the view knows which pictures it needs beside it, so that read can fail on its own.
it(`offers another try when a Markdown file beside its pictures does not open, and then shows it`, async () => {
    const file: ShareManifestFile = { path: `notes.md`, type: `text/markdown`, size: 7, blob: `f1-0` };
    let connected = false;
    const session = unstubbed<ShareSession>(`session`, {
        file: async () => {
            if (!connected) {
                throw new ShareApiError(`network`);
            }
            return new TextEncoder().encode(`# Notes`);
        },
    });
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp(FileView, { session, file, set: [file, { path: `a.png`, type: `image/png`, size: 1, blob: `f1-1` }] });
    app.component(`Icon`, IconStub);
    app.mount(element);
    await waitFor(() => expect(element.querySelector(`button`)).not.toBeNull());
    connected = true;
    element.querySelector(`button`)?.click();
    await waitFor(() => expect(element.querySelector(`h1`)?.textContent).toBe(`Notes`));
});
