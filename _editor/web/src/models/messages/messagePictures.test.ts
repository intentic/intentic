import { isDrawnPicture, pictureType } from "./messagePictures";

// Which of a message's files the conversation draws as pictures, and the type their plain bytes are drawn as.

test(`a picture this window draws is typed by its name, whatever its case`, () => {
    expect(pictureType(`screenshot.png`)).toBe(`image/png`);
    expect(pictureType(`Holiday.JPG`)).toBe(`image/jpeg`);
    expect(pictureType(`logo.svg`)).toBe(`image/svg+xml`);
    expect(pictureType(`archive.tar.webp`)).toBe(`image/webp`);
});

test(`a picture no engine draws, a document, or a name with no kind stays a file`, () => {
    expect(pictureType(`camera.heic`)).toBeUndefined();
    expect(pictureType(`scan.tiff`)).toBeUndefined();
    expect(pictureType(`churn.csv`)).toBeUndefined();
    expect(pictureType(`png`)).toBeUndefined();
    expect(pictureType(`notes.`)).toBeUndefined();
});

test(`a picked file is a picture by its own type first, then by its name`, () => {
    expect(isDrawnPicture({ name: `image`, type: `image/png` })).toBe(true);
    expect(isDrawnPicture({ name: `chart.gif`, type: `` })).toBe(true);
    expect(isDrawnPicture({ name: `photo.heic`, type: `image/heic` })).toBe(false);
    expect(isDrawnPicture({ name: `report.pdf`, type: `application/pdf` })).toBe(false);
});
