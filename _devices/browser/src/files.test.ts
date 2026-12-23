import { fetchFrom, giveTo, keptAs, keptFromAddress, type PageForFiles, Refused, sniffType, toBase64, verifiedType } from "./files.js";
import { dropStaged, putFile, readStaged, receiveFileSlice, stageMedia } from "./in-page/media.js";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

test("the bytes decide what a file is, and a web page or a contradicted claim is refused", () => {
    expect(sniffType(PNG)).toBe("image/png");
    expect(sniffType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffType(new TextEncoder().encode("\x00\x00\x00\x18ftypmp42"))).toBe("video/mp4");
    expect(sniffType(new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBPVP8 "))).toBe("image/webp");
    expect(sniffType(new TextEncoder().encode("  <!DOCTYPE html><html>"))).toBe("text/html");
    expect(verifiedType(PNG, "application/octet-stream")).toBe("image/png");
    expect(verifiedType(new TextEncoder().encode("plain words"), "text/plain; charset=utf-8")).toBe("text/plain");
    expect(() => verifiedType(new TextEncoder().encode("<html><body>Sign in</body></html>"), "image/png")).toThrow(/web page/);
    expect(() => verifiedType(new TextEncoder().encode("%PDF-1.7"), "image/png")).toThrow(/its bytes are application\/pdf/);
    expect(() => verifiedType(new TextEncoder().encode("not a png"), "image/png")).toThrow(/its bytes are not one/);
});

test("only media, documents, archives and downloads come in from an address: never an API's JSON or a page's text", () => {
    for (const kept of [
        "image/png",
        "video/mp4",
        "audio/mpeg",
        "application/pdf",
        "application/zip",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ]) {
        expect(() => keptFromAddress(kept, false)).not.toThrow();
    }
    for (const refused of ["application/json", "text/plain", "text/csv", "application/javascript", "application/octet-stream", "application/xml"]) {
        expect(() => keptFromAddress(refused, false)).toThrow(/aim at it by its ref/);
    }
    // A file the site itself hands out as a download is whatever it is.
    expect(() => keptFromAddress("text/csv", true)).not.toThrow();
});

// A page that answers each function with what `says` holds for it, and what it was called with.
const page = (
    says: ReadonlyMap<unknown, (...args: never[]) => unknown>,
    elsewhere: PageForFiles["elsewhere"] = async () => {
        throw new Refused("elsewhere");
    },
) => {
    const calls: { readonly func: unknown; readonly args: readonly unknown[] }[] = [];
    const answering: PageForFiles = {
        // SAFETY: each test says what a function answers, in the shape that function has.
        run: (async (func: unknown, args: never[]) => {
            calls.push({ func, args });
            return says.get(func)?.(...args) ?? true;
        }) as PageForFiles["run"],
        elsewhere,
        slice: 5,
    };
    return { answering, of: (func: unknown) => calls.filter((call) => call.func === func).map((call) => call.args) };
};

test("a file is read out of the page a slice at a time, and let go of there whatever happens", async () => {
    const held = page(
        new Map<unknown, (...args: never[]) => unknown>([
            [stageMedia, () => ({ ok: true, bytes: PNG.byteLength, type: "image/png", message: "" })],
            [readStaged, (_slot: string, offset: number, length: number) => ({ ok: true, data: toBase64(PNG.subarray(offset, offset + length)) })],
        ]),
    );
    const fetched = await fetchFrom(held.answering, "https://a.test/x.png", 1024);
    expect(fetched).toEqual({ data: PNG, claimed: "image/png", attachment: false });
    expect(keptAs(fetched, false)).toBe("image/png");
    expect(held.of(readStaged).map(([, offset]) => offset)).toEqual([0, 5, 10]);
    expect(held.of(dropStaged)).toHaveLength(1);

    const gone = page(
        new Map<unknown, () => unknown>([
            [stageMedia, () => ({ ok: true, bytes: 9, type: "", message: "" })],
            [readStaged, () => ({ ok: false, data: "" })],
        ]),
    );
    await expect(fetchFrom(gone.answering, "https://a.test/x.png", 1024)).rejects.toThrow(/let go of the file/);
    expect(gone.of(dropStaged)).toHaveLength(1);
});

test("only a fetch that failed outright is tried another way, and never for an address that lives in the page", async () => {
    const failed = new Map([[stageMedia, () => ({ ok: false, reason: "fetch", bytes: 0, type: "", message: "Failed to fetch" })]]);
    const other = { data: PNG, claimed: "image/png", attachment: false };
    expect(await fetchFrom(page(failed, async () => other).answering, "https://b.test/x.png", 1024)).toBe(other);
    await expect(fetchFrom(page(failed, async () => other).answering, "blob:https://a.test/1", 1024)).rejects.toThrow(/could not read that address/);
    const refused = new Map([[stageMedia, () => ({ ok: false, reason: "refused", bytes: 0, type: "", message: "Too large." })]]);
    await expect(fetchFrom(page(refused, async () => other).answering, "https://b.test/x.png", 1024)).rejects.toThrow("Too large.");
    await expect(fetchFrom(page(new Map()).answering, "file:///etc/passwd", 1024)).rejects.toThrow(/not an address a file can be fetched from/);
    // A data: address asks no page.
    const asked = page(new Map());
    expect((await fetchFrom(asked.answering, `data:image/png;base64,${toBase64(PNG)}`, 1024)).data).toEqual(PNG);
    await expect(fetchFrom(asked.answering, `data:image/png;base64,${toBase64(PNG)}`, 4)).rejects.toThrow(/nothing was saved/);
    expect(asked.of(stageMedia)).toEqual([]);
});

test("a file goes into the page in slices, and a page that lost the input is a refusal", async () => {
    const taking = page(new Map([[putFile, () => ({ ok: true, message: "" })]]));
    await giveTo(taking.answering, "pin", { data: PNG, name: "a.png", mimeType: "image/png" });
    expect(taking.of(receiveFileSlice)).toHaveLength(3);
    expect(taking.of(putFile)).toEqual([["pin", "a.png", "image/png"]]);
    const lost = page(new Map([[putFile, () => ({ ok: false, message: "The file input left the page." })]]));
    await expect(giveTo(lost.answering, "pin", { data: PNG, name: "a.png", mimeType: "image/png" })).rejects.toBeInstanceOf(Refused);
});
