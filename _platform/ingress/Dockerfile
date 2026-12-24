# syntax=docker/dockerfile:1
# The edge's image: the binary docker-release.sh built into dist-bin/ (../../_tools/scripts/image/build-blood.sh), and
# nothing else of this folder (.dockerignore).
# Config is environment variables, read in src/config.blood; never publish the internal listener or include private
# signing keys. Only BUILD_ID is baked.
# QUIC is off on Fly (README.md); on, it needs public UDP 443 on fly-global-services. Restarts drop in-memory tunnels until redial.

# Distroless rather than debian-slim, because the binary needs glibc and nothing else: its TLS roots are compiled in, it
# starts no other program, and the one file it writes is the certificate it keeps for a restart
# (/var/lib/intentic-ingress, made at first write; README.md). The root variant on purpose: on Fly the QUIC door binds
# UDP 443, a privileged port. There is no shell, so `fly ssh console` has nothing to open; Fly's checks are TCP
# (fly.toml) or an HTTP GET (fly.edge-proxy.toml), and neither runs anything in here.
FROM gcr.io/distroless/base-nossl-debian13:latest@sha256:aab9cf53da97798026be648b5437aedac7ea65ef03cdc43b2a5f362e07f4f603
LABEL org.opencontainers.image.source=https://github.com/intentic/intentic
COPY dist-bin/intentic-ingress /usr/local/bin/intentic-ingress
# Declared after the FROM it applies to, and defaulted so a hand build needs no argument. docker-release.sh passes the
# content-addressed tag it pushes, so identical content always bakes an identical value.
ARG BUILD_ID=unreleased
# `::` is dual-stack: IPv4 from Fly's proxy, and IPv6 from a peer forwarding a request for a tunnel it does not hold,
# which arrives on the Fly private network (IPv6 only). `0.0.0.0` refused every such forward, so a tunnel that
# registered on the other machine answered `no-tunnel` on every path (2026-11-04, after a deploy at 23:29).
ENV INGRESS_HOST=:: INGRESS_PORT=8080 INGRESS_BUILD=$BUILD_ID
EXPOSE 8080
CMD ["intentic-ingress"]
