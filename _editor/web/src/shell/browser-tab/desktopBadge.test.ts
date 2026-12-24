import "@intentic/testing/dom";
import { linkImage } from "./desktopBadge";

// The tab's mark as the desktop app's icon takes it (desktop-app badge.rs): an image a link carries without escaping,
// and a tooltip saying what the mark means.

describe(`an image for the app's icon`, () => {
    it(`is the PNG's base64, URL-safe and unpadded`, () => {
        expect(linkImage(`data:image/png;base64,iVBOR+w/AA==`)).toBe(`iVBOR-w_AA`);
    });

    it(`is nothing for a drawing that did not come out as a PNG`, () => {
        expect(linkImage(undefined)).toBeUndefined();
        expect(linkImage(`data:image/svg+xml;charset=utf-8,%3Csvg%3E`)).toBeUndefined();
    });
});
