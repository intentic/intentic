import { appSaves } from "../../../../testing/appSaves";
import type { Camera } from "@intentic/sandbox-contract/schemas/camera";
import { ref } from "vue";
import { mounting } from "../../../../testing/mounting";
import * as actualCameraApi from "../../../../models/sandbox/camera/cameraApi";
import * as actualCameraPreview from "../../../../models/sandbox/camera/cameraPreview";

const realApi = { ...actualCameraApi };
const realPreview = { ...actualCameraPreview };
// allow(editor-module-mock): the camera is another computer's, reached through the daemon; its frame and preview stand in.
jest.doMock("../../../../models/sandbox/camera/cameraApi", () => ({
    ...realApi,
    cameraApi: { ...realApi.cameraApi, snapshot: async () => new Blob([`jpeg`]) },
}));
jest.doMock("../../../../models/sandbox/camera/cameraPreview", () => ({
    ...realPreview,
    useCameraPreview: () => ({ view: ref({ kind: `off` }), start: () => {}, stop: () => {} }),
}));
jest.doMock("./CameraControls.vue", () => ({ default: { render: () => null } }));
const { default: CameraView } = await import("./CameraView.vue");

const camera: Camera = {
    ref: `rog:webcam`,
    device: `rog`,
    camera: `webcam`,
    label: `Webcam`,
    kind: `color`,
    facing: `front`,
    available: true,
    granted: true,
    live: false,
    readers: 0,
};
const mount = mounting();

it(`saves a snapshot under the camera and the moment, in the Android app too`, async () => {
    const page = mount(CameraView, { camera });
    [...page.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Snapshot`)?.click();
    await new Promise((resolve) => setTimeout(resolve));
    const [name] = await appSaves(() => page.querySelector<HTMLAnchorElement>(`a[download]`)?.click());
    expect(name).toMatch(/^rog-webcam-\d{4}-\d\d-\d\dT[\d-]+Z\.jpg$/u);
});
