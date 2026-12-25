import "@intentic/testing/dom";
import { storeValue } from "../app/storage/browserStorage";

// The page as the Android app shows it (nativeApp.ts). Import this before what a suite tests: a page reads it once.
storeValue(`intentic.embed`, `native`, `session`);
// jsdom has no object URLs, and bun's own refuse its blobs.
let made = 0;
URL.createObjectURL = () => `blob:page/${String((made += 1))}`;

/**
 * What the Android app saves while `press` runs, by name. It is handed the pressed link's address and nothing else, so a
 * file named only for a browser is undefined here; and it asks for the bytes once the press is over (Downloads.kt), so
 * one whose address was dropped with the press is `gone`.
 */
export const appSaves = async (press: () => unknown): Promise<readonly (string | undefined)[]> => {
    const saved: { readonly url: string; name: string | undefined }[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, `click`).mockImplementation(function (this: HTMLAnchorElement) {
        const [url = ``, name] = this.href.split(`#save=`);
        saved.push({ url, name: name === undefined ? undefined : decodeURIComponent(name) });
    });
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url) => {
        for (const file of saved.filter((each) => each.url === url)) {
            file.name = `gone`;
        }
    };
    try {
        await press();
        return saved.map((file) => file.name);
    } finally {
        URL.revokeObjectURL = revoke;
        click.mockRestore();
    }
};
