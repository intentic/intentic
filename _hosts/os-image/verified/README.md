# Verified boot and TPM attestation pilot

This test boots a sealed copy of the server image. An independent verifier checks the first TPM quote
against the expected kernel image measurement from the build. On the next boot it checks a fresh quote
against the enrolled key, firmware, kernel image and modules. The ordinary
[bootc installation](../README.md#signed-updates) keeps its development tools and update mechanism.
It does not run this service.

## Run the test

Use an x86-64 Linux host with Docker, access to `/dev/kvm`, space for a server image and temporary copies,
and 4 GiB of RAM available to each VM. The VMs run one at a time. The Docker daemon must see the same
temporary directory as the shell. Install the workspace dependencies with pnpm so the test can
bundle the SDK from the shared cryptography package. Run from the repository root.

```bash
OS_ENGINE=docker bash _hosts/os-image/build.sh --edition server --tag localhost/intentic-pilot:dev
bash _hosts/os-image/verified/run.sh localhost/intentic-pilot:dev
```

Skip the first command if you have a trusted local server image. The script runs code from that image
and seals its contents, so use a clean build without personal data or credentials. It resolves the tag
to a local image ID. It does no signature verification of its input.

To keep the tested disk, public certificate and build measurements, pass a new directory as the second argument to
`run.sh`, for example `"$HOME/intentic-boot-test"`. After both configurations pass, the directory holds
`verified.raw`, `test.crt` and `measurements.json`. The disk is unencrypted. Each build uses a fresh test key and deletes the
private key before boot. The test enrolls the certificate only in disposable OVMF firmware. It leaves
the host's Secure Boot keys, disks and TPM alone. Keep the certificate out of production trust stores.

## What runs

[seal.sh](seal.sh) signs a unified kernel image (UKI) containing the kernel, initramfs and command line.
The command line fixes the partition IDs and root hash. [dm-verity](https://docs.kernel.org/admin-guide/device-mapper/verity.html)
checks the read-only EROFS root as blocks are read. A failed check triggers a kernel panic.

The [quote service](intentic-attest) checks Secure Boot, lockdown, [module signature enforcement](https://docs.kernel.org/admin-guide/module-signing.html),
SELinux enforcement, the root mapping and translated IOMMU domains for both storage partitions. It checks
that Docker, SSH, pairing and the two login consoles are inactive. These are local startup checks. The TPM
does not independently inspect services or DMA mappings. The VM has no network or access to the owner's disk.

The guest waits for a challenge on the serial console. [verify.py](verify.py) uses
[tpm2_checkquote](https://tpm2-tools.readthedocs.io/en/latest/man/tpm2_checkquote.1/) to verify the signature,
nonce and exact SHA-256 PCR selection. It replays the EFI log and the Linux Integrity Measurement Architecture
(IMA) log against the signed PCR values.

| PCR | What the verifier compares |
| --- | --- |
| 0, 2, 4, 7 | Firmware, option ROMs, boot applications and Secure Boot policy against the enrolled values |
| 11, 12 | [systemd-stub measurements](https://www.freedesktop.org/software/systemd/man/latest/systemd-stub.html) and the expected initrd phases for this image |
| 10 | IMA events in load order for replay, then the sorted event hashes including duplicates for comparison across boots |

Module probes can run in a different order each boot. IMA measures the modules. The kernel signature
policy controls which modules can load. This profile does not appraise every executable.

## Check a machine from a separate verifier

Use a trusted Linux computer with Python 3 and `tpm2-tools`. Copy `measurements.json` directly from
the trusted build to that computer. Keep it separate from anything the guest sends.
[ukify](https://www.freedesktop.org/software/systemd/man/latest/ukify.html) predicts the SHA-256 value
of PCR 11 from the kernel image sections. Enrollment requires the quoted value to match the prediction
for the end of the initramfs phase. This covers the embedded command line and its root hash.

Check the firmware policy and physical connection before enrolling. The verifier pins the first
attestation public key and measurements locally. It does not validate a manufacturer's endorsement
certificate. An attacker controlling the first exchange could present a software key and fabricated
measurements, even with the expected PCR 11 value.

After the guest prints `Intentic verified boot ready`, release the serial port from any terminal program.
Run the first command once from this directory. After another boot, run the second with the same pin file.
Replace the device path with the verifier's serial port.

```bash
python3 verify.py enroll-local pc.json --measurements measurements.json --serial /dev/ttyUSB0
python3 verify.py check pc.json --serial /dev/ttyUSB0
```

The port uses 115200 baud, 8N1. Without `--serial`, relay the verifier's one line of 64 hex digits to
the guest and pipe the complete `EVIDENCE` line back to the verifier's stdin within 120 seconds.
Use pipes for long lines. A terminal in canonical mode can truncate the logs. Accept only a successful
`check` exit. Enrollment creates a private file and refuses to replace an existing one. Protect the file
against edits. Investigate changes to the firmware, disk, image or modules before enrolling a new baseline.

Evidence contains a stable public key and raw boot and module logs, which can identify a device or
disclose paths. Keep them on the verifier.

## Application integrity checks

The [local integrity API and TypeScript SDK](integrity-api.md) let a backend check one action
without receiving the TPM key or event logs. The verifier signs a 60-second verdict after checking
the enrolled boot. The guest uses a fresh TPM key to answer a second challenge bound to the
application's TLS connection. Only the separate verifier computer hosts the local API.

## Test coverage and limits

[test.py](test.py) runs QEMU q35 with OVMF and a software TPM, first with virtio-blk and then NVMe.
Each configuration must pass a repeat boot. Tests reject a missing or wrong build measurement during
enrollment, a reused response, a different key or baseline,
and changes to the PCR values, quote, signature or either log. Separate boots must reject an altered UKI,
a corrupted root block and storage without IOMMU translation. The SDK test exercises admission and
renewal over TLS, including rejection of a different connection, a swapped session key, a forged proof
and withdrawal of the enrollment while a request is pending.

No physical PC has qualified yet. Start with a dedicated x86-64 test machine with UEFI Secure Boot,
TPM 2.0, a serial console and translated PCI storage. Record its model, firmware version and boot policy.
Repeat the tests across cold boots, check recovery after firmware and OS updates and measure boot time,
storage latency and application frame times against the normal installation. The VM test reports verifier
time for one response, excluding generation and transfer. It also times the full SDK exchange after
boot and TLS setup, including the software TPM and virtual serial link. There is no per-frame hook or continuous
memory scan. Encryption, block verification and microVMs can still cost CPU time, memory and I/O.

[GrapheneOS requires rollback protection for firmware and the OS](https://grapheneos.org/faq)
on supported devices. Its [Auditor](https://attestation.app/about) uses hardware-backed device identity.
This pilot can detect a change from a trusted baseline. It has no hardware minimum version, and a valid
signature alone can cover an older image. A fresh quote cannot rule out a compromised running kernel,
external input devices or cheating in a game. The test image runs no game or desktop.
