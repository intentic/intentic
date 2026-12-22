import type { Cameras } from "@intentic/sandbox-contract/schemas/camera";
import type { CameraControls } from "@intentic/sandbox-contract/schemas/camera-sessions";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../../lib/queryKeys";
import { cameraApi } from "./cameraApi";

// What the sandbox may see on every connected computer, granted or not (`camera.cameras`), for a device page, and one
// camera's controls as they stand (`camera.controls`). The listing changes when a card switch flips (the page reads it
// again then, DeviceCamera.vue), a session or a stream starts or stops (again, on the watch's frame), or a camera is
// plugged in or out on the computer, which nothing tells the sandbox: a slow read while the page is open catches that.
const CAMERAS_POLL_MS = 30_000;

export const useCameras = (enabled: MaybeRefOrGetter<boolean>) => {
    const { query } = useSandboxQuery<Cameras>(
        {
            queryKey: computed(() => rpcKey(`camera.cameras`)),
            queryFn: () => cameraApi.cameras(),
            enabled: computed(() => toValue(enabled)),
            // allow(product-polling): a camera plugged in or out on the owner's computer tells the sandbox nothing; only while the list is open
            refetchInterval: CAMERAS_POLL_MS,
            // A refusal is the answer, said where the list would be; asking again at once says it twice.
            retry: false,
        },
    );
    return query;
};

/** Camera `ref`'s controls, read while `enabled`: reading them opens the device on the computer, never its capture. */
export const useCameraControls = (ref: MaybeRefOrGetter<string>, enabled: MaybeRefOrGetter<boolean>) => {
    const { query } = useSandboxQuery<CameraControls>(
        {
            queryKey: computed(() => rpcKey(`camera.controls`, { camera: toValue(ref) })),
            queryFn: () => cameraApi.controls(toValue(ref)),
            enabled: computed(() => toValue(enabled)),
            retry: false,
        },
    );
    return query;
};
