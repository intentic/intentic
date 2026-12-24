#!/usr/bin/env bash
# Makes the certificates the tests use: a root, a server's for localhost under it, and another server's that nobody signed
# but itself. They guard nothing, so their keys are kept here.
set -euo pipefail
cd "$(dirname "$0")"
key() { openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt -out "$1"; }
key root.key
openssl req -x509 -new -key root.key -days 36500 -subj "/CN=quic tests" -out root.pem \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign"
names="subjectAltName=DNS:localhost,DNS:*.edge.test,IP:127.0.0.1,IP:::1"
key server.key
openssl req -new -key server.key -subj "/CN=quic tests server" |
  openssl x509 -req -CA root.pem -CAkey root.key -days 36500 -out server.pem \
    -extfile <(printf '%s\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n' "$names") 2>/dev/null
key other.key
openssl req -x509 -new -key other.key -days 36500 -subj "/CN=another server" -out other.pem -addext "$names" \
  -addext "basicConstraints=critical,CA:FALSE"
rm root.key
