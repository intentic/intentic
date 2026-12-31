import type { Log } from "@intentic/local-agent";
import type { StackImagePins } from "@intentic/sandbox-contract/schemas/device-stacks";
import { repoOf, type ServiceImage } from "../deploy-health.js";
import { type Docker, READ_TIMEOUT_MS } from "../stacks.js";

/* THE IMAGES A STACK RAN BEFORE AN OPERATION, held so going back finds them. A pull or a build moves a name
   (`ghcr.io/me/web:main`, `shop-web`) to the new image, and what becomes of the old one is the engine's: Docker's classic
   store keeps it without a name, and the containerd store, the default on a new Docker 29, deletes it as soon as no
   container runs it (seen on 29.10: `up` with the old image pinned by its id failed, "No such image"). So each gets one
   more name before anything is fetched, `<repository>:intentic-before-<stack>-<service>`, under its own repository, since
   that store finds `repository@sha256:…` only by an image of that repository. The name moves on with the next deploy of the
   stack: one version back stays on the computer, for the board's own Roll back too. */

const TAG_MAX = 128;
// An image the reference names no repository for (one started by its id) gets one of ours.
const LOCAL_REPO = "intentic-before";

const heldName = (stack: string, { ref, service }: ServiceImage): string => {
    const tag = `intentic-before-${stack}-${service}`.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, TAG_MAX);
    const repo = ref === "" || ref.startsWith("sha256:") || /^[0-9a-f]{64}$/.test(ref) ? LOCAL_REPO : repoOf(ref);
    return `${repo}:${tag}`;
};

export const holdImages = async (stack: string, images: readonly ServiceImage[], docker: Docker, log: Log): Promise<void> => {
    for (const image of images) {
        const held = await docker(["tag", image.id, heldName(stack, image)], { timeoutMs: READ_TIMEOUT_MS });
        if (held.status !== 0) {
            // One already gone from the store (its container runs on without it) can only be fetched again by its digest.
            log(`stack ${stack}: the image ${image.service} runs now could not be held for going back (${held.stderr.trim()}).`);
        }
    }
};

const imageId = async (reference: string, docker: Docker): Promise<string | undefined> => {
    const found = await docker(["image", "inspect", "--format", "{{.Id}}", reference], { timeoutMs: READ_TIMEOUT_MS });
    return found.status === 0 ? found.stdout.trim() : undefined;
};

// The pins the version before is brought up with: `kept`, the ones it had, and one for each service whose reference no
// longer leads to the image it ran. A service that needs none gets none, so its container is not made again. `known` pins
// a service that had no container to read its image from.
export const pinsFor = async (images: readonly ServiceImage[], kept: StackImagePins, known: StackImagePins, docker: Docker): Promise<StackImagePins> => {
    const read = new Set(images.map(({ service }) => service));
    const pins: Record<string, string> = { ...Object.fromEntries(Object.entries(known).filter(([service]) => !read.has(service))), ...kept };
    for (const { service, ref, id, pin } of images) {
        if ((await imageId(ref, docker)) === id) {
            continue;
        }
        // Its digest where that still finds it here, else its id, else its digest all the same, which compose fetches.
        const byDigest = (await imageId(pin, docker)) === id;
        pins[service] = byDigest || (await imageId(id, docker)) === undefined ? pin : id;
    }
    return pins;
};
