import { draftStretch } from "./pageDraft";

// The frame a draft is written into is this window's own origin, and its seal does not stop a document leaving by itself.
it(`lets no refresh or base through, wherever the stream cuts it`, () => {
    const page = `<p>1 < 2</p><meta content="0;url=https://elsewhere.example" http-equiv="refresh"><BASE href="https://elsewhere.example">`;
    const inert = page.replace(`<meta`, `<intentic-inert-meta`).replace(`<BASE`, `<intentic-inert-BASE`);
    for (let cut = 0; cut <= page.length; cut += 1) {
        const first = draftStretch(page.slice(0, cut), 0);
        expect(first.markup + draftStretch(page, first.until).markup).toBe(inert);
    }
});
