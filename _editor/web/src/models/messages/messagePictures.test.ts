import { isDrawnPicture, pictureType } from "./messagePictures";

// Which of a message's files are drawn as pictures: one no engine draws would stand as a broken image.
it(`draws a picture by its own type first, then by its name, and leaves one no engine draws as a file`, () => {
    expect([`Holiday.JPG`, `logo.svg`, `archive.tar.webp`, `camera.heic`, `scan.tiff`, `png`, `notes.`].map(pictureType)).toEqual([
        `image/jpeg`,
        `image/svg+xml`,
        `image/webp`,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
    const picked = [
        { name: `image`, type: `image/png` },
        { name: `chart.gif`, type: `` },
        { name: `photo.heic`, type: `image/heic` },
        { name: `report.pdf`, type: `application/pdf` },
    ];
    expect(picked.map(isDrawnPicture)).toEqual([true, true, false, false]);
});
