# Verified boot and TPM attestation pilot

A lab test that boots a sealed copy of the server image and has a separate computer check its TPM quote.

The installed Intentic OS does none of this. No physical PC has passed it yet.

## Run the test

On x86-64 Linux with Docker and `/dev/kvm`, from the repository root:

```bash
OS_ENGINE=docker bash _hosts/os-image/build.sh --edition server --tag localhost/intentic-pilot:dev
bash _hosts/os-image/verified/run.sh localhost/intentic-pilot:dev
```

Use a clean image without personal data: its contents are sealed into the test disk. A second argument to `run.sh` keeps the disk, certificate and `measurements.json`.

## Check a machine from a separate verifier

Copy `measurements.json` straight from the trusted build to a Linux computer with `tpm2-tools`. When the guest prints `Intentic verified boot ready`, enroll once, then check after each later boot:

```bash
python3 verify.py enroll-local pc.json --measurements measurements.json --serial /dev/ttyUSB0
python3 verify.py check pc.json --serial /dev/ttyUSB0
```

## Rules

- Enrollment trusts the first contact. It does not check the chip maker's certificate.
- A passing check does not rule out a compromised running kernel, and an older signed image also passes.
- The evidence holds a stable public key and boot logs that identify the machine. Keep it on the verifier.

## Key files

- [seal.sh](seal.sh): signs one kernel image that pins the root's hash.
- [verify.py](verify.py): checks the quote and logs.
- [test.py](test.py): the accepted and rejected cases.
- [integrity-api.md](integrity-api.md): letting an application backend use the verdict.
