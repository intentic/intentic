import { procedure } from "../protocol/route-meta.js";
import { NamedSecondHostSchema, NameSecondHostSchema } from "../schemas/second-host.js";

// (2026-12-31) THE COMPUTER THAT WOULD TAKE THIS SANDBOX OVER when the one it runs on is lost (schemas/second-host.ts). Only
// naming it needs the two computers and so this daemon; whether it is there, its owner's press and taking it back are the
// platform's (api-contract second-schemas.ts), which still answers when this sandbox does not.

export const secondHostContract = {
    name: procedure
        .meta({ control: "never", agent: "card" })
        .route({
            method: "POST",
            path: "/system/second-host",
            summary: "Name the computer that takes this sandbox over",
            description:
                "Hands another of your computers what it needs to restore this sandbox from its newest backup outside this computer: the backup's key, sealed so that only that computer opens it, and where the backups are. From then on it asks the platform whether you pressed to take over. Nothing takes over by itself. A computer that cannot read the backups yet is named all the same, and the answer says why it cannot.",
        })
        .input(NameSecondHostSchema)
        .output(NamedSecondHostSchema),
};
