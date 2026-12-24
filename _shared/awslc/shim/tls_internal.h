// What tls_config.c and tls_session.c share.
#ifndef INTENTIC_AWSLC_TLS_INTERNAL_H
#define INTENTIC_AWSLC_TLS_INTERNAL_H

#include <openssl/bio.h>
#include <openssl/ssl.h>
#include <openssl/x509.h>

#include "tls.h"

typedef struct itc_tls_config itc_tls_config;

typedef struct {
  uint8_t *data;
  // The bytes in use are from `start` to `end`.
  size_t start, end, capacity;
} itc_tls_buffer;

typedef struct {
  SSL *ssl;
  itc_tls_config *config;
  itc_tls_buffer in, out;
  int ended, peer_closed, said_goodbye, no_certificate;
  // Who a client asked for: a DNS name, or an address in `ip`.
  char name[256];
  uint8_t ip[16];
  size_t ip_len;
  int32_t fault, code;
  // Why the peer's certificate was refused, as X509_V_ERR_* and in words, written while it is at hand. From malloc.
  int refused;
  char *refusal;
  const char *reason;
} itc_tls_session;

struct itc_tls_config {
  int holders;
  int server, trust_anyone;
  // The time given for the tests, and whether one was.
  int64_t clock;
  int has_clock;
  SSL_CTX *ctx;
  BIO_METHOD *transport;
  uint8_t *alpn;
  size_t alpn_len;
  // Which slot answers for which name, NULL for a client without one.
  struct itc_tls_names *names;
  // SHA-256 of each certificate refused by name.
  uint8_t (*denied)[32];
  size_t denied_count;
  // Roots that may only vouch for some names.
  struct itc_tls_constraint *constraints;
  size_t constraint_count;
};

// One root of roots.c: its DER in base64. `names` is the DER of the NameConstraints Mozilla holds it to, and NULL for most.
typedef struct {
  const char *base64;
  const char *names;
  size_t names_len;
} itc_tls_bundled_root;
extern const itc_tls_bundled_root itc_tls_bundled_roots[];
extern const size_t itc_tls_bundled_root_count;

// The session an SSL belongs to. Its app data is left to whoever drives the SSL.
itc_tls_session *itc_tls_session_of(const SSL *ssl);
int itc_tls_session_attach(itc_tls_session *session);
int itc_tls_transport_methods(BIO_METHOD *method);
void itc_tls_config_retain(itc_tls_config *config);
void itc_tls_config_drop(itc_tls_config *config);

#endif
