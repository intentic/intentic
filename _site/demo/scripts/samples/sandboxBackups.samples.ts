import type { GroupSamples } from "./context.ts";

export const sandboxBackupsSamples: GroupSamples<`sandboxBackups`> = () => {
    const hostId = `ada-pc`;
    const folder = `E:\\intentic-backups`;
    const passphrase = `demo recovery passphrase`;
    const content = JSON.stringify({
        format: `ickit/1`,
        kdf: { alg: `argon2id`, m: 65_536, t: 3, p: 1, salt: btoa(`demo salt`) },
        nonce: btoa(`demo nonce`),
        sealed: btoa(`demo recovery kit`),
    });

    return {
        toFolder: { hostId, folder, slugs: [`docs-site`] },
        inFolder: { hostId, folder },
        kit: { hostId, passphrase },
        openKit: { hostId, content, passphrase },
        restore: { hostId, folder, slug: `old-blog` },
        daily: { hostId, on: true },
        deleteHere: { hostId, slug: `billing-api` },
    };
};
