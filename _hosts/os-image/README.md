# os-image

The Intentic OS images: bootc images built from Fedora's packages that boot into Docker, `ic` and a first sandbox.

Editions are server, desktop, and desktop for NVIDIA. An update is a newer image in a second deployment, with the old one kept for rollback.

## Rules

- Sign updates before moving a channel tag. CI publishes nothing until `signing/os.pub` and its private key exist.
- Sign with cosign 2. Cosign 3 attaches signatures where the machine does not look.
- `/etc` is copied per deployment and `/var` is shared, so anything a rollback must keep lives in `/var`.
- Never blacklist nouveau in the NVIDIA image: it is the fallback when the NVIDIA module will not load.
- The installer erases the first internal disk. `intentic.disk=/dev/...` names another.
- TPM unlock measures Secure Boot only, so another signed boot medium can unseal the disk.

## Build and test

```bash
bash build.sh --edition server      # build an image
bash disk.sh --type iso             # make the installer
bash view.sh up                     # boot it in a VM shown in the editor
```

[smoke.sh](smoke.sh) boots it in QEMU, [install-test.sh](install-test.sh) runs the installer, and [metal.sh](metal.sh) updates a physical test machine (`--help` lists its settings).

## Signed updates

Done once by the owner, secrets first. Keep `cosign.key` out of the repository.

```bash
cosign generate-key-pair
gh secret set OS_COSIGN_PRIVATE_KEY < cosign.key
gh secret set OS_COSIGN_PASSWORD
cp cosign.pub _hosts/os-image/signing/os.pub     # commit this
```

A new key takes two releases: first a policy that accepts both.

## NVIDIA and the machine owner key

Off until this is done. Each machine confirms the key once at its keyboard.

```bash
openssl req -new -x509 -newkey rsa:4096 -nodes -sha256 -days 36500 -batch \
    -subj "/CN=Intentic OS kernel modules/" -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=digitalSignature" -addext "extendedKeyUsage=codeSigning" -keyout mok.key -out mok.pem
gh secret set OS_MOK_PRIVATE_KEY < mok.key
cp mok.pem _hosts/os-image/signing/mok.pem       # commit this
```

## Key files

- [base/rootfs.sh](base/rootfs.sh): every package and why.
- [Containerfile](Containerfile): the server edition. [Containerfile.desktop](Containerfile.desktop) builds on it.
- [installer/image/install](installer/image/install): what the installer does to a disk.
- [checks.sh](checks.sh): what a booted machine must pass.
- [verified/README.md](verified/README.md): the verified boot pilot.
