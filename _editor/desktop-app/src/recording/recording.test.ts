import { registerDesktopCatalog } from "../i18n";
import { type RecordingQuestion, recordingTitle } from "./recording";

await registerDesktopCatalog();

it(`asks for what the program wants and no more`, () => {
    const question: RecordingQuestion = { slug: `chat`, name: `Chat`, microphone: true, camera: false };
    expect(recordingTitle(question)).toBe(`Let Chat use the microphone?`);
    expect(recordingTitle({ ...question, microphone: false, camera: true })).toBe(`Let Chat use the camera?`);
    expect(recordingTitle({ ...question, camera: true })).toBe(`Let Chat use the microphone and camera?`);
});
