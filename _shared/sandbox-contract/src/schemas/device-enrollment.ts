// How a computer enrolls with a sandbox: what a machine agent sends with its pairing, and what each door answers it.
import { z } from "zod";
import { MachineIdentitySchema, MachineIdSchema } from "./hosts.js";
import { PeerEnrollmentAnswerSchema } from "./peer-enrollment.js";

// A machine may be reachable via desktop sync and a host capability at once; the two are one row when both say the same
// `machineId` and the same environment, and separate rows whenever either has not said (an agent too old to carry it).
// `machine` is the enrollment's name for the box, and what the revoke route takes: its device connection's key, or its ssh
// key's comment for one that holds no device card.
export const DeviceSyncSchema = z.object({
    machine: z.string(),
    // "sync" is files+ports, single-holder per sandbox; "mirror" is ports only, any number of machines.
    mode: z.enum(["sync", "mirror"]),
    // When this machine last used its enrollment; absent means never, not merely unknown, and is not healthy.
    seenAt: z.number().optional(),
    // The computer and the environment on it that hold this enrollment, as its agent said when enrolling or in a report
    // since; absent until an agent new enough to say has done so.
    machineId: MachineIdSchema.optional(),
    environment: z.string().optional(),
});
export type DeviceSync = z.infer<typeof DeviceSyncSchema>;

// A public host key as a machine pins it in known_hosts: its type and base64 body, no comment and nothing after.
export const SshHostKeySchema = z
    .string()
    .regex(/^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,2}$/);

// POST /system/authorized-key: how an agent released before 1.468.0 enrolls its SSH key for desktop sync, and how any agent
// asks a daemon that old, redeeming a pairing token. Every field past `key` is optional: an older agent sends none of them
// and is still enrolled.
// The key, and the computer and environment enrolling it (the same identity a device redeem sends), so the
// enrollment joins that machine's card.
export const SyncEnrollmentRequestSchema = MachineIdentitySchema.extend({
    // One authorized_keys line; its comment is the name the enrollment goes by (`DeviceSync.machine`).
    key: z.string(),
});
export type SyncEnrollmentRequest = z.infer<typeof SyncEnrollmentRequestSchema>;

// The daemon's answer to an enrollment. Every field is optional for the agent reading it, since each arrived in a later
// daemon than the route: without `syncToken` the agent refuses the enrollment, without `mode` it reads "sync", and
// without `hostKey` it falls back to recording whatever key the sandbox presents first.
export const SyncEnrollmentAnswerSchema = z.object({
    ok: z.literal(true).optional(),
    // Authorizes the ports poll, the machine report and the SSH transport, sent as `x-intentic-sync`.
    syncToken: z.string().optional(),
    // What the pairing granted: a member's pairing only ever enrolls "mirror".
    mode: z.enum(["sync", "mirror"]).optional(),
    // The public key the sandbox's sshd presents (an SshHostKeySchema line), for the agent to pin under the pairing's
    // alias. Checked by the agent on its own, so a key it cannot read costs the pin, never the enrollment.
    hostKey: z.string().optional(),
});
export type SyncEnrollmentAnswer = z.infer<typeof SyncEnrollmentAnswerSchema>;

// What POST /system/hosts/enroll answers a machine agent, one redemption for whatever its pairing was good for: `card` when
// that was a device connection, `mode` and `hostKey` when it was this sandbox's files, the one `token` opening each it
// names. A daemon before 1.468.0 knows the connection alone and names no `mode`, whatever key it was sent.
export const HostEnrollmentAnswerSchema = SyncEnrollmentAnswerSchema.pick({ mode: true, hostKey: true }).extend({
    ...PeerEnrollmentAnswerSchema.shape,
    card: z.string().optional(),
});
export type HostEnrollmentAnswer = z.infer<typeof HostEnrollmentAnswerSchema>;
