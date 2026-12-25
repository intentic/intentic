import { documentDataScript, documentPictureTag, readDocument, type TypedDocument, withPictures } from "./typed-document.js";

const DOCUMENT: TypedDocument = {
    parts: [
        { kind: "text", markdown: "a </script> b" },
        { kind: "fold", title: "More", parts: [{ kind: "picture", src: "picture:0", alt: "One" }] },
    ],
};

describe("a filed document", () => {
    it("is read back whatever its words hold, its pictures by their place in the plain copy", () => {
        const src = "data:image/png;base64,AAAA";
        expect(readDocument(`<body>${documentPictureTag(0, src, "One")}</body>${documentDataScript(DOCUMENT)}`)).toEqual(
            withPictures(DOCUMENT, () => src),
        );
    });

    it("draws no picture but one filed with it", () => {
        const html = (src: string) => readDocument(`${documentPictureTag(0, src, "One")}${documentDataScript(DOCUMENT)}`);
        for (const src of ["https://a.test/x.png", "/work/x.png", "data:text/html;base64,AAAA"]) {
            expect(html(src)).toEqual(withPictures(DOCUMENT, () => ""));
        }
    });

    it("is none where the page has no parts, or one this app does not know", () => {
        expect(readDocument("<p>a page</p>")).toBeUndefined();
        const newer = { parts: [{ kind: "hologram" }] } as unknown as TypedDocument;
        expect(readDocument(documentDataScript(newer))).toBeUndefined();
    });
});
