#include <stdlib.h>
#include <string.h>

#include <openssl/err.h>
#include <openssl/mem.h>
#include <openssl/pool.h>
#include <openssl/x509v3.h>

#include "tls_internal.h"

enum {
  RECORD = 16 * 1024,
  // Ciphertext held for a caller that has not read: more than three records, so one is always whole.
  IN_LIMIT = 64 * 1024,
  // Plaintext is sealed while less than this waits to be sent.
  OUT_LIMIT = 64 * 1024,
  // What the handshake may add on top: a long certificate chain goes out in one flight.
  OUT_HARD_LIMIT = 256 * 1024,
};

// ---- Buffers ----------------------------------------------------------------------------------------------------
// Memory only while there is something in it: most of a server's sessions are idle at any moment.

static size_t held(const itc_tls_buffer *b) { return b->end - b->start; }

static int put(itc_tls_buffer *b, const uint8_t *from, size_t count) {
  if (count == 0) return 1;
  if (b->capacity - b->end < count) {
    size_t have = held(b), want = have + count;
    if (b->capacity >= want && b->start >= have) {
      memcpy(b->data, b->data + b->start, have);
    } else {
      size_t capacity = want < 2048 ? 2048 : want + want / 2;
      uint8_t *data = malloc(capacity);
      if (data == NULL) return 0;
      if (have != 0) memcpy(data, b->data + b->start, have);
      free(b->data);
      b->data = data;
      b->capacity = capacity;
    }
    b->start = 0;
    b->end = have;
  }
  memcpy(b->data + b->end, from, count);
  b->end += count;
  return 1;
}

static void empty(itc_tls_buffer *b) {
  free(b->data);
  memset(b, 0, sizeof *b);
}

static size_t take(itc_tls_buffer *b, uint8_t *to, size_t most) {
  size_t count = held(b) < most ? held(b) : most;
  if (count != 0) memcpy(to, b->data + b->start, count);
  b->start += count;
  if (b->start == b->end) empty(b);
  return count;
}

// ---- The transport libssl reads and writes -----------------------------------------------------------------------

static int transport_read(BIO *bio, char *out, int len) {
  itc_tls_session *s = BIO_get_data(bio);
  BIO_clear_retry_flags(bio);
  if (len <= 0) return 0;
  size_t count = take(&s->in, (uint8_t *)out, (size_t)len);
  if (count != 0) return (int)count;
  if (s->ended) return 0;
  BIO_set_retry_read(bio);
  return -1;
}

static int transport_write(BIO *bio, const char *in, int len) {
  itc_tls_session *s = BIO_get_data(bio);
  BIO_clear_retry_flags(bio);
  if (len <= 0) return 0;
  if (held(&s->out) + (size_t)len > OUT_HARD_LIMIT) {
    BIO_set_retry_write(bio);
    return -1;
  }
  return put(&s->out, (const uint8_t *)in, (size_t)len) ? len : -1;
}

static long transport_ctrl(BIO *bio, int op, long number, void *pointer) {
  (void)bio, (void)number, (void)pointer;
  return op == BIO_CTRL_FLUSH;
}

int itc_tls_transport_methods(BIO_METHOD *method) {
  return BIO_meth_set_read(method, transport_read) && BIO_meth_set_write(method, transport_write) &&
         BIO_meth_set_ctrl(method, transport_ctrl);
}

// ---- Making one -------------------------------------------------------------------------------------------------

static itc_tls_session *as_session(uint64_t handle) { return (itc_tls_session *)(uintptr_t)handle; }

// The labels of a host name as rustls takes them: letters, digits, `-` inside and `_`, and not a number at the end,
// which would be an address somebody mistyped.
static int is_dns_name(const char *name) {
  size_t label = 0;
  int number = 1;
  for (const char *at = name;; at++) {
    char c = *at;
    if (c == '.' || c == 0) {
      if (label == 0 || label > 63 || at[-1] == '-') return 0;
      if (c == 0) return !number;
      label = 0;
      number = 1;
      continue;
    }
    int digit = c >= '0' && c <= '9';
    if (!digit && !(c >= 'a' && c <= 'z') && !(c >= 'A' && c <= 'Z') && c != '_' && (c != '-' || label == 0)) return 0;
    number = number && digit;
    label++;
  }
}

// The name goes to the server, unless it is an address (RFC 6066 has no form for one), and is what the server's
// certificate has to be for (tls_config.c, `verify`).
static int set_name(itc_tls_session *s, const uint8_t *name, size_t name_len) {
  if (name_len == 0 || name_len >= sizeof s->name || memchr(name, 0, name_len) != NULL) return 0;
  memcpy(s->name, name, name_len);
  ASN1_OCTET_STRING *ip = a2i_IPADDRESS(s->name);
  if (ip != NULL) {
    s->ip_len = (size_t)ASN1_STRING_length(ip);
    if (s->ip_len <= sizeof s->ip) memcpy(s->ip, ASN1_STRING_get0_data(ip), s->ip_len);
    ASN1_OCTET_STRING_free(ip);
    return s->ip_len <= sizeof s->ip;
  }
  if (s->name[name_len - 1] == '.') s->name[--name_len] = 0;
  return name_len <= 253 && is_dns_name(s->name) && SSL_set_tlsext_host_name(s->ssl, s->name);
}

static int take_side(itc_tls_session *s, const uint8_t *name, size_t name_len) {
  if (s->config->server) {
    SSL_set_accept_state(s->ssl);
    return 1;
  }
  SSL_set_connect_state(s->ssl);
  return set_name(s, name, name_len);
}

static int start(itc_tls_session *s, const uint8_t *name, size_t name_len) {
  s->ssl = SSL_new(s->config->ctx);
  BIO *transport = BIO_new(s->config->transport);
  if (s->ssl == NULL || transport == NULL) {
    BIO_free(transport);
    return 0;
  }
  BIO_set_data(transport, s);
  BIO_set_init(transport, 1);
  // One reference for both directions, which SSL_free gives back.
  SSL_set_bio(s->ssl, transport, transport);
  SSL_set_shed_handshake_config(s->ssl, 1);
  return itc_tls_session_attach(s) && take_side(s, name, name_len);
}

static itc_tls_session *session_for(uint64_t config) {
  itc_tls_session *s = calloc(1, sizeof *s);
  if (s == NULL) return NULL;
  s->config = (itc_tls_config *)(uintptr_t)config;
  itc_tls_config_retain(s->config);
  return s;
}

uint64_t itc_tls_session_new(uint64_t config, const uint8_t *name, size_t name_len) {
  itc_tls_session *s = session_for(config);
  if (s == NULL) return 0;
  int ok = start(s, name, name_len);
  ERR_clear_error();
  if (ok) return (uint64_t)(uintptr_t)s;
  itc_tls_session_free((uint64_t)(uintptr_t)s);
  return 0;
}

void itc_tls_session_free(uint64_t handle) {
  itc_tls_session *s = as_session(handle);
  SSL_free(s->ssl);
  empty(&s->in);
  empty(&s->out);
  free(s->refusal);
  itc_tls_config_drop(s->config);
  free(s);
}

// ---- For QUIC, which carries the handshake itself -------------------------------------------------------------------

void *itc_tls_quic_new(uint64_t config, const uint8_t *name, size_t name_len) {
  itc_tls_session *s = session_for(config);
  if (s == NULL) return NULL;
  s->ssl = SSL_new(s->config->ctx);
  int ok = s->ssl != NULL && itc_tls_session_attach(s) && SSL_set_min_proto_version(s->ssl, TLS1_3_VERSION) &&
           SSL_set_max_proto_version(s->ssl, TLS1_3_VERSION) && take_side(s, name, name_len);
  ERR_clear_error();
  if (ok) return s->ssl;
  itc_tls_session_free((uint64_t)(uintptr_t)s);
  return NULL;
}

void itc_tls_quic_free(void *ssl) {
  if (ssl != NULL) itc_tls_session_free((uint64_t)(uintptr_t)itc_tls_session_of(ssl));
}

const char *itc_tls_quic_refusal(void *ssl) {
  const itc_tls_session *s = itc_tls_session_of(ssl);
  if (s->no_certificate) return "no server certificate chain resolved";
  if (s->refused == X509_V_OK) return NULL;
  return s->refusal != NULL ? s->refusal : X509_verify_cert_error_string(s->refused);
}

// ---- Bytes ------------------------------------------------------------------------------------------------------

static void set_fault(itc_tls_session *s, int32_t kind, int32_t code, const char *reason) {
  s->fault = kind;
  s->code = code;
  s->reason = reason == NULL ? "" : reason;
  // Nothing the peer sends matters any more.
  empty(&s->in);
}

// What libssl's answer means: 0 to come back with more bytes, -1 for a session that is over.
static int32_t settle(itc_tls_session *s, int answer) {
  int why = SSL_get_error(s->ssl, answer);
  // The last is libssl's own word for it; the ones before are what libcrypto told libssl.
  uint32_t error = ERR_peek_last_error();
  if (why == SSL_ERROR_WANT_READ || why == SSL_ERROR_WANT_WRITE) return 0;
  if (why == SSL_ERROR_ZERO_RETURN) {
    s->peer_closed = 1;
    empty(&s->in);
    if (SSL_is_init_finished(s->ssl)) return 0;
    set_fault(s, ITC_TLS_FAULT_TRUNCATED, 0, NULL);
  } else if (s->no_certificate) {
    set_fault(s, ITC_TLS_FAULT_NO_CERTIFICATE, 0, NULL);
  } else if (why == SSL_ERROR_SSL && ERR_GET_LIB(error) == ERR_LIB_SSL) {
    int reason = ERR_GET_REASON(error);
    if (reason == SSL_R_CERTIFICATE_VERIFY_FAILED) {
      long code = SSL_get_verify_result(s->ssl);
      set_fault(s, ITC_TLS_FAULT_CERTIFICATE, (int32_t)code,
                s->refusal != NULL ? s->refusal : X509_verify_cert_error_string(code));
    } else if (reason >= SSL_AD_REASON_OFFSET) {
      set_fault(s, ITC_TLS_FAULT_ALERT, reason - SSL_AD_REASON_OFFSET,
                SSL_alert_desc_string_long(reason - SSL_AD_REASON_OFFSET));
    } else {
      set_fault(s, ITC_TLS_FAULT_PROTOCOL, reason, ERR_reason_error_string(error));
    }
  } else if (s->ended && error == 0) {
    set_fault(s, ITC_TLS_FAULT_TRUNCATED, 0, NULL);
  } else {
    set_fault(s, ITC_TLS_FAULT_PROTOCOL, ERR_GET_REASON(error), ERR_reason_error_string(error));
  }
  ERR_clear_error();
  return -1;
}

uint64_t itc_tls_session_room(uint64_t handle) {
  itc_tls_session *s = as_session(handle);
  return IN_LIMIT - held(&s->in);
}

uint64_t itc_tls_session_feed(uint64_t handle, const uint8_t *cipher, size_t cipher_len) {
  itc_tls_session *s = as_session(handle);
  // A session that is over takes everything and keeps nothing, so a caller's loop ends.
  if (s->fault || s->peer_closed || s->ended) return cipher_len;
  size_t room = IN_LIMIT - held(&s->in);
  size_t count = cipher_len < room ? cipher_len : room;
  return put(&s->in, cipher, count) ? count : 0;
}

void itc_tls_session_end(uint64_t handle) { as_session(handle)->ended = 1; }

int32_t itc_tls_session_step(uint64_t handle) {
  itc_tls_session *s = as_session(handle);
  if (s->fault) return -1;
  if (SSL_is_init_finished(s->ssl)) return 1;
  ERR_clear_error();
  int done = SSL_do_handshake(s->ssl);
  return done == 1 ? 1 : settle(s, done);
}

int32_t itc_tls_session_read(uint64_t handle, uint8_t *out, size_t out_len, uint64_t *got) {
  itc_tls_session *s = as_session(handle);
  *got = 0;
  if (s->fault) return -1;
  if (s->peer_closed || !SSL_is_init_finished(s->ssl)) return 0;
  while (*got < out_len) {
    size_t want = out_len - *got;
    ERR_clear_error();
    int count = SSL_read(s->ssl, out + *got, want > RECORD ? RECORD : (int)want);
    if (count <= 0) return settle(s, count);
    *got += (uint64_t)count;
  }
  return 0;
}

int32_t itc_tls_session_write(uint64_t handle, const uint8_t *plain, size_t plain_len, uint64_t *took) {
  itc_tls_session *s = as_session(handle);
  *took = 0;
  if (s->fault) return -1;
  if (s->said_goodbye) return -2;
  if (!SSL_is_init_finished(s->ssl)) return 0;
  while (*took < plain_len && held(&s->out) < OUT_LIMIT) {
    size_t want = plain_len - *took;
    ERR_clear_error();
    int count = SSL_write(s->ssl, plain + *took, want > RECORD ? RECORD : (int)want);
    if (count <= 0) return settle(s, count);
    *took += (uint64_t)count;
  }
  return 0;
}

uint64_t itc_tls_session_pending(uint64_t handle) { return held(&as_session(handle)->out); }

uint64_t itc_tls_session_drain(uint64_t handle, uint8_t *out, size_t out_len) {
  return take(&as_session(handle)->out, out, out_len);
}

int32_t itc_tls_session_close_notify(uint64_t handle) {
  itc_tls_session *s = as_session(handle);
  if (s->fault || s->said_goodbye || !SSL_is_init_finished(s->ssl)) return 0;
  s->said_goodbye = 1;
  ERR_clear_error();
  int said = SSL_shutdown(s->ssl) >= 0;
  ERR_clear_error();
  return said;
}

// ---- What was agreed --------------------------------------------------------------------------------------------

int32_t itc_tls_session_is_established(uint64_t handle) {
  itc_tls_session *s = as_session(handle);
  return !s->fault && SSL_is_init_finished(s->ssl);
}

int32_t itc_tls_session_peer_closed(uint64_t handle) { return as_session(handle)->peer_closed; }

uint16_t itc_tls_session_group(uint64_t handle) { return SSL_get_group_id(as_session(handle)->ssl); }

uint16_t itc_tls_session_version(uint64_t handle) { return (uint16_t)SSL_version(as_session(handle)->ssl); }

uint16_t itc_tls_session_cipher(uint64_t handle) {
  const SSL_CIPHER *cipher = SSL_get_current_cipher(as_session(handle)->ssl);
  return cipher == NULL ? 0 : SSL_CIPHER_get_protocol_id(cipher);
}

static uint64_t copied(const void *from, size_t len, uint8_t *out, size_t out_len) {
  if (len != 0 && len <= out_len) memcpy(out, from, len);
  return len;
}

uint64_t itc_tls_session_alpn(uint64_t handle, uint8_t *out, size_t out_len) {
  const uint8_t *name = NULL;
  unsigned len = 0;
  SSL_get0_alpn_selected(as_session(handle)->ssl, &name, &len);
  return copied(name, len, out, out_len);
}

uint64_t itc_tls_session_server_name(uint64_t handle, uint8_t *out, size_t out_len) {
  const char *name = SSL_get_servername(as_session(handle)->ssl, TLSEXT_NAMETYPE_host_name);
  return name == NULL ? 0 : copied(name, strlen(name), out, out_len);
}

uint64_t itc_tls_session_peer_certificate(uint64_t handle, uint64_t index, uint8_t *out, size_t out_len) {
  const STACK_OF(CRYPTO_BUFFER) *chain = SSL_get0_peer_certificates(as_session(handle)->ssl);
  if (chain == NULL || index >= sk_CRYPTO_BUFFER_num(chain)) return 0;
  const CRYPTO_BUFFER *der = sk_CRYPTO_BUFFER_value(chain, index);
  return copied(CRYPTO_BUFFER_data(der), CRYPTO_BUFFER_len(der), out, out_len);
}

uint64_t itc_tls_session_fault(uint64_t handle, int32_t *kind, int32_t *code, uint8_t *out, size_t out_len) {
  itc_tls_session *s = as_session(handle);
  *kind = s->fault;
  *code = s->code;
  size_t len = s->reason == NULL ? 0 : strlen(s->reason);
  if (len > out_len) len = out_len;
  return copied(s->reason, len, out, out_len);
}
