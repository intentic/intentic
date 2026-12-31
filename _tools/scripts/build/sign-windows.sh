#!/usr/bin/env bash
# Authenticode-sign one exe/DLL for desktop and helper builds; the updater's minisign key serves a separate purpose.
# Linux builds use jsign for service/hardware-held keys or osslsigncode for permitted file-held/test certificates.
# Set WINDOWS_SIGN_TOOL and its branch's masked secrets; unset means an explicit unsigned skip for developer builds.
# docs/ops/windows-code-signing.md describes provider setup and tradeoffs.
set -euo pipefail

# DOES THIS BINARY ALREADY CARRY A SIGNATURE — read off the file itself, with no Windows tool and no
# dependency this image might not have.
#
# An Authenticode signature is appended to the PE and pointed at by data directory entry 4 of the optional
# header, the Certificate Table. A zero entry means unsigned; a non-zero one means there are bytes there.
# That is not a validity check — it does not say the certificate chains, or that the digest matches — and it
# does not need to be: this exists to catch an artifact that never went through the signer at all, which is
# the failure a release can actually have. Validity is the CA's problem and Windows'.
#
# Layout: `e_lfanew` at 0x3C points at "PE\0\0"; the COFF header is 20 bytes; the optional header's magic
# says PE32 (0x10b) or PE32+ (0x20b), which is the only thing that moves the data directories (96 vs 112
# bytes in); entry 4 is 32 bytes past their start, as an 8-byte (offset, size) pair.
u32() { # u32 <file> <byte offset> — little-endian, as decimal
    od -A n -t u4 -j "$2" -N 4 -- "$1" | tr -d ' \n'
}
u16() {
    od -A n -t u2 -j "$2" -N 2 -- "$1" | tr -d ' \n'
}

is_signed_pe() {
    local file="$1" pe magic dirs size
    [ -f "$file" ] || return 1
    pe="$(u32 "$file" 60)"
    [ -n "$pe" ] || return 1
    magic="$(u16 "$file" $((pe + 24)))"
    case "$magic" in
        267) dirs=$((pe + 24 + 96)) ;;  # 0x10b, PE32
        523) dirs=$((pe + 24 + 112)) ;; # 0x20b, PE32+
        *) return 1 ;;
    esac
    size="$(u32 "$file" $((dirs + 32 + 4)))"
    [ -n "$size" ] && [ "$size" -gt 0 ]
}

# `--check <file>` asks that question on its own, which is what the release verification uses to make "we
# sign our installers" a checked fact rather than an intention.
if [ "${1:-}" = "--check" ]; then
    is_signed_pe "${2:?usage: sign-windows.sh --check <file>}"
    exit $?
fi

# `--if-unsigned <file>` leaves a signed file as it is: jsign adds a second signature rather than replacing the first, and
# build-desktop.sh bundles the app it already signed once more, for the Store's installer.
IF_UNSIGNED=0
if [ "${1:-}" = "--if-unsigned" ]; then
    IF_UNSIGNED=1
    shift
fi

TARGET="${1:?usage: sign-windows.sh [--if-unsigned] <file>}"

if [ ! -f "$TARGET" ]; then
    echo "error: nothing to sign at $TARGET" >&2
    exit 2
fi

if [ "$IF_UNSIGNED" -eq 1 ] && is_signed_pe "$TARGET"; then
    echo "==> $(basename "$TARGET") is already signed"
    exit 0
fi

# A TIMESTAMP IS NOT OPTIONAL. Without one, every signature this release makes stops verifying the day the
# certificate expires — which for a downloadable installer means old versions start warning again on a date
# nobody wrote down. With one, an RFC-3161 authority attests that the signing happened while the certificate
# was valid, and the signature outlives it.
TIMESTAMP_URL="${WINDOWS_SIGN_TIMESTAMP_URL:-http://timestamp.digicert.com}"
# SHA-256 throughout: SHA-1 Authenticode has not been accepted by Windows for years.
DIGEST="${WINDOWS_SIGN_DIGEST:-SHA-256}"
NAME="${WINDOWS_SIGN_NAME:-Intentic}"
SITE="${WINDOWS_SIGN_URL:-https://intentic.dev}"

# AN ACCESS TOKEN FOR AZURE ARTIFACT SIGNING, on stdout.
#
# Two ways in, tried in this order:
#   1. AZURE_CLIENT_SECRET set: the app registration's client secret, exchanged directly.
#   2. Inside a GitHub Actions job that holds `id-token: write`: the job's own OIDC token, which the app
#      registration trusts through a federated credential (docs/ops/windows-code-signing.md). Nothing to store
#      and nothing to rotate, which is why it is the one the release uses.
# Both need AZURE_TENANT_ID and AZURE_CLIENT_ID, which identify and are not secret.
#
# Each request is tried again while its server says it is not there right now, never when it says no. A failed one ends it
# here by `|| return`, since `set -e` does not hold inside `$(…)`: a 503 for the job's token went on as an empty one, and
# the release failed on Entra's 401 for that (2026-12-31).
azure_token() {
    : "${AZURE_TENANT_ID:?Artifact Signing needs AZURE_TENANT_ID (or a token in WINDOWS_SIGN_STOREPASS)}"
    : "${AZURE_CLIENT_ID:?Artifact Signing needs AZURE_CLIENT_ID (or a token in WINDOWS_SIGN_STOREPASS)}"
    local endpoint="https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token"
    local scope="https://codesigning.azure.net/.default"
    local response assertion
    local ask=(curl -fsS --retry 5 --retry-connrefused --retry-max-time 180 --connect-timeout 15 --max-time 60)
    if [ -n "${AZURE_CLIENT_SECRET:-}" ]; then
        response="$("${ask[@]}" "$endpoint" \
            --data-urlencode grant_type=client_credentials \
            --data-urlencode "client_id=${AZURE_CLIENT_ID}" \
            --data-urlencode "client_secret=${AZURE_CLIENT_SECRET}" \
            --data-urlencode "scope=${scope}")" || return
    elif [ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] && [ -n "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
        assertion="$("${ask[@]}" -H "Authorization: Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
            "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=api://AzureADTokenExchange" | jq -er .value)" || return
        response="$("${ask[@]}" "$endpoint" \
            --data-urlencode grant_type=client_credentials \
            --data-urlencode "client_id=${AZURE_CLIENT_ID}" \
            --data-urlencode client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer \
            --data-urlencode "client_assertion=${assertion}" \
            --data-urlencode "scope=${scope}")" || return
    else
        echo "error: no Azure credential to sign with — set AZURE_CLIENT_SECRET, or run in a GitHub job with 'id-token: write'" >&2
        return 2
    fi
    printf '%s' "$response" | jq -er .access_token
}

# Jsign uses separate requests to fetch the Azure certificate chain and to sign the file. A rollover between them can
# fail verification before Jsign writes a signature. A fresh process fetches the chain again.
run_jsign() {
    if [ "$WINDOWS_SIGN_STORETYPE" != "TRUSTEDSIGNING" ]; then
        jsign "$@"
        return
    fi

    local output status delay
    for delay in 5 15 45 0; do
        if output="$(jsign "$@" 2>&1)"; then
            printf '%s\n' "$output"
            return
        else
            status=$?
        fi
        printf '%s\n' "$output" >&2
        if [ "$delay" -eq 0 ] || [[ "$output" != *"java.security.SignatureException: Signature verification failed, the private key doesn't match the certificate"* ]]; then
            return "$status"
        fi
        echo "==> Azure Artifact Signing certificate mismatch for $(basename "$TARGET"). Retrying in ${delay}s." >&2
        sleep "$delay"
    done
}

case "${WINDOWS_SIGN_TOOL:-}" in
    "")
        # The unsigned path, and it is a normal one: every local build, every CI build that is not a release.
        # Loud rather than silent, because "why does Windows still warn" is a question worth answering in the
        # build log of the release that did not sign.
        echo "==> not signing $(basename "$TARGET") — WINDOWS_SIGN_TOOL is unset (Windows will warn on this build)"
        exit 0
        ;;

    jsign)
        # The key lives in a service; `WINDOWS_SIGN_STORETYPE` picks which one and the rest is that service's
        # own addressing. Examples, in the shape jsign documents them:
        #   TRUSTEDSIGNING  STORE=https://plc.codesigning.azure.net/  ALIAS=<account>/<certificate profile>
        #   AZUREKEYVAULT   STORE=<vault name>                        ALIAS=<certificate name>
        #   DIGICERTONE     STORE=<api-key>|<cert.p12>|<password>     ALIAS=<certificate alias>
        # STOREPASS is the credential for whichever of those it is, and is the only secret value here.
        : "${WINDOWS_SIGN_STORETYPE:?jsign needs WINDOWS_SIGN_STORETYPE}"
        : "${WINDOWS_SIGN_STORE:?jsign needs WINDOWS_SIGN_STORE}"
        : "${WINDOWS_SIGN_ALIAS:?jsign needs WINDOWS_SIGN_ALIAS}"
        if [ "$WINDOWS_SIGN_STORETYPE" = "TRUSTEDSIGNING" ]; then
            # AZURE ARTIFACT SIGNING (formerly Trusted Signing). Its STOREPASS is an Entra access token, which
            # lives about an hour — shorter than a release, so no secret can hold one. With STOREPASS unset, a
            # fresh token is minted here for every file signed (azure_token, below). Microsoft's own timestamp
            # authority by default, the one the service documents: its certificates live three days, so the
            # timestamp is the only thing keeping a signature valid past Thursday.
            TIMESTAMP_URL="${WINDOWS_SIGN_TIMESTAMP_URL:-http://timestamp.acs.microsoft.com}"
            if [ -z "${WINDOWS_SIGN_STOREPASS:-}" ]; then
                WINDOWS_SIGN_STOREPASS="$(azure_token)"
            fi
        fi
        : "${WINDOWS_SIGN_STOREPASS:?jsign needs WINDOWS_SIGN_STOREPASS}"
        # Read by jsign from the environment rather than argv, so the credential never shows in a process list.
        export WINDOWS_SIGN_STOREPASS
        echo "==> signing $(basename "$TARGET") with jsign (${WINDOWS_SIGN_STORETYPE})"
        run_jsign \
            --storetype "$WINDOWS_SIGN_STORETYPE" \
            --keystore "$WINDOWS_SIGN_STORE" \
            --alias "$WINDOWS_SIGN_ALIAS" \
            --storepass env:WINDOWS_SIGN_STOREPASS \
            --alg "$DIGEST" \
            --tsaurl "$TIMESTAMP_URL" \
            --tsmode RFC3161 \
            --name "$NAME" \
            --url "$SITE" \
            "$TARGET"
        ;;

    osslsigncode)
        # A certificate held as a file. `-in`/`-out` rather than in place: osslsigncode refuses to write its
        # output over its input, and the caller (tauri, or one of the build scripts) expects the path it gave
        # us to be the signed one afterwards.
        : "${WINDOWS_SIGN_PFX:?osslsigncode needs WINDOWS_SIGN_PFX (path to a .pfx)}"
        : "${WINDOWS_SIGN_PFX_PASSWORD:?osslsigncode needs WINDOWS_SIGN_PFX_PASSWORD}"
        echo "==> signing $(basename "$TARGET") with osslsigncode"
        signed="${TARGET}.signed"
        osslsigncode sign \
            -pkcs12 "$WINDOWS_SIGN_PFX" \
            -pass "$WINDOWS_SIGN_PFX_PASSWORD" \
            -h "$(echo "$DIGEST" | tr -d '-' | tr '[:upper:]' '[:lower:]')" \
            -ts "$TIMESTAMP_URL" \
            -n "$NAME" \
            -i "$SITE" \
            -in "$TARGET" \
            -out "$signed"
        mv -f "$signed" "$TARGET"
        ;;

    *)
        echo "error: unknown WINDOWS_SIGN_TOOL '${WINDOWS_SIGN_TOOL}' (expected 'jsign' or 'osslsigncode')" >&2
        exit 2
        ;;
esac

echo "==> signed $(basename "$TARGET")"
