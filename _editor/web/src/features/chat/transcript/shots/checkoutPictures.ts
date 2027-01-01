import { agentScope } from "../../../../app/workspaceScope";
import { nameShownPictures } from "../../../../lib/markdown/namedPictures";
import { downloadOriginal, picture } from "../../../../models/workspace/home/thumbnails";
import { forgetShot, shotLook } from "./shotLooks";
import type { ShotPictures } from "./shotPictures";

/** A live chat's pictures, drawn by the sandbox out of the checkout its agent works in; undefined for the shared tree. */
export const checkoutPictures = (agent: () => string | undefined): ShotPictures => ({
    picture: (path, size) => picture(agentScope(agent()), path, size),
    look: (path) => shotLook(agent(), path),
    download: (path) => void downloadOriginal(agentScope(agent()), path),
    forget: (path) => forgetShot(agent(), path),
    name: (paths) => nameShownPictures(agent(), paths),
});
