import { cameraContract } from "@intentic/sandbox-contract/contracts/camera.contract";
import type { AuditActor } from "@intentic/sandbox-contract/schemas/audit";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { actorOfCaller } from "../../audit/audit-actor.js";
import type { Services } from "../../composition.js";
import { sessionWatchFrames } from "../sensor-sessions.js";
import { CameraRefused } from "./camera-broker.js";

/* The editor's `camera.*` procedures (contracts/camera.contract.ts), over the broker (camera-broker.ts) and the
   watching sessions (watching.ts). Seeing which cameras there are and which are open, and stopping a session, are
   anyone's who sees the sandbox; reading or changing a camera's controls, starting a session and reading its events are
   the owner's or a maintainer's (the routes' floors), and a person's: a program's credential never reaches them, and an
   agent does the same through its `camera` tools instead. A daemon without auth has one person, the owner. Frames are
   the raw routes' (camera.routes.ts). */

type CameraRoutesServices = Pick<Services, "auth" | "camera" | "watching">;

const STATUS = {
    400: "BAD_REQUEST",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    409: "CONFLICT",
    502: "BAD_GATEWAY",
    503: "SERVICE_UNAVAILABLE",
} as const satisfies Record<CameraRefused["status"], string>;

// A refusal the broker or the sessions worded, as the route's answer; anything else is a fault and goes through as one.
const answered = async <T>(work: Promise<T>): Promise<T> => {
    try {
        return await work;
    } catch (error) {
        if (error instanceof CameraRefused) {
            throw new ORPCError(STATUS[error.status], { message: error.message });
        }
        throw error;
    }
};

const personOf = (services: CameraRoutesServices, context: OrpcContext, what: string): AuditActor => {
    if (services.auth !== undefined && context.identity === undefined) {
        throw new ORPCError("FORBIDDEN", { message: `${what} is a person's; an agent does it with its \`camera\` tools.` });
    }
    return actorOfCaller(context.identity, context.principal);
};

export const createCameraRoutes = (services: CameraRoutesServices) => {
    const i = implement(cameraContract).$context<OrpcContext>();
    return {
        cameras: i.cameras.handler(async () => ({ cameras: await services.camera.cameras() })),
        controls: i.controls.handler(async ({ input, context }) => {
            personOf(services, context, "Reading a camera's controls");
            return { camera: input.camera, controls: await answered(services.camera.controls(input.camera)) };
        }),
        setControls: i.setControls.handler(async ({ input, context }) => {
            const actor = personOf(services, context, "Changing a camera's controls");
            const by = { label: "the editor", actor };
            const controls = input.set === undefined ? await answered(services.camera.controls(input.camera)) : await answered(services.camera.setControls(input.camera, input.set, by));
            return { camera: input.camera, controls };
        }),
        sessions: i.sessions.handler(async () => ({ sessions: await services.watching.list() })),
        start: i.start.handler(({ input, context }) => answered(services.watching.start(input, { actor: personOf(services, context, "A watching session") }))),
        events: i.events.handler(async ({ input }) => {
            const { id, ...ask } = input;
            const read = await services.watching.events(id, ask);
            if (read === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `No watching session is called "${id}".` });
            }
            return read;
        }),
        stop: i.stop.handler(async ({ input, context }) => {
            const session = await services.watching.stop(input.id, "asked", actorOfCaller(context.identity, context.principal));
            if (session === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `No watching session is called "${input.id}".` });
            }
            return session;
        }),
        watch: i.watch.handler(async function* ({ signal }) {
            yield* sessionWatchFrames(services.watching, signal);
        }),
    };
};
