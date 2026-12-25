import "@intentic/testing/dom";

// In the Android app, which is handed a download's address alone and reads the bytes back only once the press is over
// (Downloads.kt): an address dropped with the press saved nothing, and one that named no file was saved under a number.
// Said before the import, since a page reads where it is once.
sessionStorage.setItem(`intentic.embed`, `native`);
const { saveAddress, saveBlob } = await import("./saveBlob");

const URL_OF_IT = `blob:https://app.example/1`;
const before = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
const revoked = jest.fn();

beforeEach(() => {
    jest.useFakeTimers();
    Object.assign(URL, { createObjectURL: () => URL_OF_IT, revokeObjectURL: revoked });
});
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    Object.assign(URL, before);
});

it(`names the file in the address the app is handed, and holds the address past the press`, () => {
    const pressed: { href: string; download: string }[] = [];
    jest.spyOn(HTMLAnchorElement.prototype, `click`).mockImplementation(function (this: HTMLAnchorElement) {
        pressed.push({ href: this.href, download: this.download });
    });
    saveBlob(new Blob([`a`]), `audit log.jsonl`);
    expect(pressed).toEqual([{ href: `${URL_OF_IT}#save=audit%20log.jsonl`, download: `audit log.jsonl` }]);
    jest.advanceTimersByTime(5_000);
    expect(revoked).not.toHaveBeenCalled();
    jest.advanceTimersByTime(60_000);
    expect(revoked).toHaveBeenCalledWith(URL_OF_IT);
});

it(`names a file a sandbox sends from an address, which the app would show in a browser tab without it`, () => {
    const pressed: string[] = [];
    jest.spyOn(HTMLAnchorElement.prototype, `click`).mockImplementation(function (this: HTMLAnchorElement) {
        pressed.push(this.href);
    });
    saveAddress(`https://sandbox-1.example/browser/downloads/file?ticket=t-1`, `Q3 report.pdf`);
    expect(pressed).toEqual([`https://sandbox-1.example/browser/downloads/file?ticket=t-1#save=Q3%20report.pdf`]);
});
