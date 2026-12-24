// Packets that belong to no connection: where one should go, whether it may open a connection, and the answers a server
// gives without keeping anything: version negotiation, Retry, a refusal and a stateless reset.
#include <openssl/rand.h>
#include <string.h>

#include "internal.h"

enum { RETRY_SECONDS = 15 };  // how long a client has to come back with its token

int itq_to_sockaddr(const itq_addr *in, ngtcp2_sockaddr_union *out, ngtcp2_socklen *len) {
  memset(out, 0, sizeof *out);
  if (in->family == 4) {
    out->in.sin_family = AF_INET;
    out->in.sin_port = htons(in->port);
    memcpy(&out->in.sin_addr, in->ip, 4);
    *len = sizeof out->in;
    return 1;
  }
  if (in->family == 6) {
    out->in6.sin6_family = AF_INET6;
    out->in6.sin6_port = htons(in->port);
    memcpy(&out->in6.sin6_addr, in->ip, 16);
    out->in6.sin6_scope_id = in->scope;
    *len = sizeof out->in6;
    return 1;
  }
  return 0;
}

void itq_from_sockaddr(const ngtcp2_sockaddr *in, itq_addr *out) {
  static const uint8_t MAPPED[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};
  memset(out, 0, sizeof *out);
  if (in->sa_family == AF_INET) {
    struct sockaddr_in v4;
    memcpy(&v4, in, sizeof v4);
    out->family = 4;
    out->port = ntohs(v4.sin_port);
    memcpy(out->ip, &v4.sin_addr, 4);
  } else if (in->sa_family == AF_INET6) {
    struct sockaddr_in6 v6;
    memcpy(&v6, in, sizeof v6);
    out->port = ntohs(v6.sin6_port);
    if (memcmp(&v6.sin6_addr, MAPPED, sizeof MAPPED) == 0) {
      // A socket open to both families says it this way.
      out->family = 4;
      memcpy(out->ip, (const uint8_t *)&v6.sin6_addr + sizeof MAPPED, 4);
    } else {
      out->family = 6;
      out->scope = v6.sin6_scope_id;
      memcpy(out->ip, &v6.sin6_addr, 16);
    }
  }
}

int itq_same_addr(const itq_addr *a, const itq_addr *b) {
  return a->family == b->family && a->port == b->port && a->scope == b->scope &&
         memcmp(a->ip, b->ip, a->family == 4 ? 4 : 16) == 0;
}

int32_t itq_route(const uint8_t *packet, size_t packet_len, itq_route_answer *out) {
  memset(out, 0, sizeof *out);
  ngtcp2_version_cid ids;
  int refused = ngtcp2_pkt_decode_version_cid(&ids, packet, packet_len, ID_BYTES);
  if (refused != 0 && refused != NGTCP2_ERR_VERSION_NEGOTIATION) return ITQ_OK;
  if (ids.dcidlen > sizeof out->dcid || ids.scidlen > sizeof out->scid) return ITQ_OK;
  if ((packet[0] & 0x80) == 0) {
    out->kind = ITQ_ROUTE_SHORT;
  } else if (refused != 0 || (ids.version != 0 && ids.version != NGTCP2_PROTO_VER_V1)) {
    // Only a packet as large as a client's first is answered, so that the answer is never the larger one.
    out->kind = packet_len >= NGTCP2_MAX_UDP_PAYLOAD_SIZE ? ITQ_ROUTE_VERSION : ITQ_ROUTE_DROP;
  } else {
    out->kind = ITQ_ROUTE_LONG;
  }
  out->dcid_len = (uint32_t)ids.dcidlen;
  out->scid_len = (uint32_t)ids.scidlen;
  if (ids.dcidlen > 0) memcpy(out->dcid, ids.dcid, ids.dcidlen);
  if (ids.scidlen > 0) memcpy(out->scid, ids.scid, ids.scidlen);
  return ITQ_OK;
}

// The original id the client chose, out of a Retry token of ours. 0 when the token is not one, -1 when it is one gone bad.
static int retry_token(const ngtcp2_pkt_hd *hd, const uint8_t *key, const itq_addr *from, uint64_t now,
                       ngtcp2_cid *original) {
  ngtcp2_sockaddr_union addr;
  ngtcp2_socklen addr_len;
  if (hd->tokenlen == 0 || hd->token[0] != NGTCP2_CRYPTO_TOKEN_MAGIC_RETRY2) return 0;
  if (!itq_to_sockaddr(from, &addr, &addr_len)) return -1;
  return ngtcp2_crypto_verify_retry_token2(original, hd->token, hd->tokenlen, key, KEY_BYTES, hd->version, &addr.sa,
                                           addr_len, &hd->dcid, RETRY_SECONDS * NGTCP2_SECONDS, now) == 0
             ? 1
             : -1;
}

int itq_opening(const uint8_t *packet, size_t packet_len, const uint8_t *key, const itq_addr *from, uint64_t now,
                ngtcp2_pkt_hd *hd, ngtcp2_cid *original) {
  if (ngtcp2_accept(hd, packet, packet_len) != 0 || hd->version != NGTCP2_PROTO_VER_V1) return 0;
  int proved = retry_token(hd, key, from, now, original);
  return proved < 0 ? 3 : proved > 0 ? 2 : 1;
}

int32_t itq_admit(const uint8_t *packet, size_t packet_len, const uint8_t *key, size_t key_len, const itq_addr *from,
                  uint64_t now) {
  ngtcp2_pkt_hd hd;
  ngtcp2_cid original;
  if (key_len != KEY_BYTES) return 0;
  return itq_opening(packet, packet_len, key, from, now, &hd, &original);
}

int64_t itq_write_versions(const uint8_t *dcid, size_t dcid_len, const uint8_t *scid, size_t scid_len, uint8_t *out,
                           size_t out_len) {
  // The first is one of those kept for this, so that clients keep to ignoring a version they do not know.
  uint8_t chance[2];
  if (dcid_len > 20 || scid_len > 20 || RAND_bytes(chance, sizeof chance) != 1) return ITQ_BAD_ARGUMENT;
  uint32_t offered[2] = {0x0a0a0a0au | (uint32_t)(chance[1] & 0xf0u) << 24, NGTCP2_PROTO_VER_V1};
  ngtcp2_ssize len = ngtcp2_pkt_write_version_negotiation(out, out_len, chance[0], scid, scid_len, dcid, dcid_len,
                                                          offered, 2);
  return len < 0 ? ITQ_BAD_ARGUMENT : len;
}

int64_t itq_write_retry(const uint8_t *packet, size_t packet_len, const uint8_t *key, size_t key_len,
                        const itq_addr *from, uint64_t now, uint8_t *out, size_t out_len) {
  ngtcp2_pkt_hd hd;
  ngtcp2_cid next;
  ngtcp2_sockaddr_union addr;
  ngtcp2_socklen addr_len;
  uint8_t token[NGTCP2_CRYPTO_MAX_RETRY_TOKENLEN2];
  if (key_len != KEY_BYTES || ngtcp2_accept(&hd, packet, packet_len) != 0 || !itq_to_sockaddr(from, &addr, &addr_len)) {
    return ITQ_BAD_ARGUMENT;
  }
  next.datalen = ID_BYTES;
  if (RAND_bytes(next.data, ID_BYTES) != 1) return ITQ_NO_MEMORY;
  ngtcp2_ssize token_len = ngtcp2_crypto_generate_retry_token2(token, key, key_len, hd.version, &addr.sa, addr_len,
                                                               &next, &hd.dcid, now);
  if (token_len < 0) return ITQ_NO_MEMORY;
  ngtcp2_ssize len =
      ngtcp2_crypto_write_retry(out, out_len, hd.version, &hd.scid, &next, &hd.dcid, token, (size_t)token_len);
  return len < 0 ? ITQ_BAD_ARGUMENT : len;
}

int64_t itq_write_refusal(const uint8_t *packet, size_t packet_len, uint64_t code, uint8_t *out, size_t out_len) {
  ngtcp2_pkt_hd hd;
  if (code > NGTCP2_MAX_VARINT || ngtcp2_accept(&hd, packet, packet_len) != 0) return ITQ_BAD_ARGUMENT;
  ngtcp2_ssize len =
      ngtcp2_crypto_write_connection_close(out, out_len, hd.version, &hd.scid, &hd.dcid, code, NULL, 0);
  return len < 0 ? ITQ_BAD_ARGUMENT : len;
}

int64_t itq_write_reset(const uint8_t *key, size_t key_len, const uint8_t *dcid, size_t dcid_len, uint8_t *out,
                        size_t out_len) {
  ngtcp2_cid id;
  ngtcp2_stateless_reset_token token;
  uint8_t noise[64];
  if (key_len != KEY_BYTES || dcid_len != ID_BYTES || out_len < NGTCP2_STATELESS_RESET_TOKENLEN + 5) {
    return ITQ_BAD_ARGUMENT;
  }
  ngtcp2_cid_init(&id, dcid, dcid_len);
  if (RAND_bytes(noise, sizeof noise) != 1 ||
      ngtcp2_crypto_generate_stateless_reset_token(token.data, key, key_len, &id) != 0) {
    return ITQ_NO_MEMORY;
  }
  ngtcp2_ssize len = ngtcp2_pkt_write_stateless_reset2(out, out_len, &token, noise, sizeof noise);
  return len < 0 ? ITQ_BAD_ARGUMENT : len;
}
