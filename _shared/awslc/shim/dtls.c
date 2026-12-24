#if defined(_WIN32)
// For struct timeval. The rest of Windows' headers has macros with the names of AWS-LC's types.
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#else
#include <sys/time.h>
#endif

#include <string.h>
#include <time.h>

#include <openssl/bio.h>
#include <openssl/ec_key.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/mem.h>
#include <openssl/nid.h>
#include <openssl/pool.h>
#include <openssl/rand.h>
#include <openssl/sha.h>
#include <openssl/ssl.h>
#include <openssl/x509.h>

#include "dtls.h"

enum {
  // A record's plaintext is at most 2^14 bytes (RFC 6347, 4.1); the rest is its header and what sealing adds.
  DATAGRAM_MAX = 16384 + 512,
  // Datagrams waiting to be sent. A flight is five or six; past this one is lost, as the network may lose it.
  WAITING_MAX = 256 * 1024,
};

typedef struct {
  SSL_CTX *ctx;
  SSL *ssl;
  BIO_METHOD *transport;
  X509 *certificate;
  uint8_t fingerprint[SHA256_DIGEST_LENGTH], expected[SHA256_DIGEST_LENGTH];
  uint32_t mtu;
  uint64_t now;
  uint8_t in[DATAGRAM_MAX];
  size_t in_len;
  // Datagrams to send, each after its length in two bytes, from `out_start` to `out_end`.
  uint8_t *out;
  size_t out_start, out_end, out_capacity;
  int failed, stranger;
  const char *reason;
} itc_dtls;

static itc_dtls *of(uint64_t handle) { return (itc_dtls *)(uintptr_t)handle; }

// ---- The transport: a datagram in, datagrams out ----------------------------------------------------------------

static int transport_read(BIO *bio, char *out, int out_len) {
  itc_dtls *s = BIO_get_data(bio);
  BIO_clear_retry_flags(bio);
  if (s->in_len == 0) {
    BIO_set_retry_read(bio);
    return -1;
  }
  size_t count = s->in_len < (size_t)out_len ? s->in_len : (size_t)out_len;
  memcpy(out, s->in, count);
  s->in_len = 0;
  return (int)count;
}

static int transport_write(BIO *bio, const char *in, int in_len) {
  itc_dtls *s = BIO_get_data(bio);
  BIO_clear_retry_flags(bio);
  if (in_len <= 0 || in_len > UINT16_MAX) return in_len;
  size_t need = (size_t)in_len + 2;
  if (s->out_start == s->out_end) s->out_start = s->out_end = 0;
  if (s->out_end - s->out_start + need > WAITING_MAX) return in_len;
  if (s->out_capacity - s->out_end < need) {
    size_t used = s->out_end - s->out_start, capacity = used + need + 4096;
    uint8_t *grown = OPENSSL_malloc(capacity);
    if (grown == NULL) return in_len;
    if (used != 0) memcpy(grown, s->out + s->out_start, used);
    OPENSSL_free(s->out);
    s->out = grown;
    s->out_start = 0;
    s->out_end = used;
    s->out_capacity = capacity;
  }
  uint8_t *at = s->out + s->out_end;
  at[0] = (uint8_t)(in_len >> 8);
  at[1] = (uint8_t)in_len;
  memcpy(at + 2, in, (size_t)in_len);
  s->out_end += need;
  return in_len;
}

static long transport_control(BIO *bio, int command, long number, void *pointer) {
  (void)bio;
  (void)number;
  (void)pointer;
  return command == BIO_CTRL_FLUSH ? 1 : 0;
}

// ---- Who we are ----------------------------------------------------------------------------------------------------

static EVP_PKEY *new_key(void) {
  EC_KEY *ec = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
  EVP_PKEY *key = EVP_PKEY_new();
  int ok = ec != NULL && key != NULL && EC_KEY_generate_key(ec) && EVP_PKEY_set1_EC_KEY(key, ec);
  EC_KEY_free(ec);
  if (ok) return key;
  EVP_PKEY_free(key);
  return NULL;
}

// Nobody checks more of it than its hash: the names and dates are only what a certificate has to have.
static X509 *new_certificate(EVP_PKEY *key) {
  enum { DAY = 24 * 60 * 60 };
  uint8_t serial[8];
  int64_t now = (int64_t)time(NULL);
  X509 *certificate = X509_new();
  BIGNUM *number = BN_new();
  int ok = certificate != NULL && number != NULL && RAND_bytes(serial, sizeof serial);
  serial[0] = (uint8_t)((serial[0] & 0x7f) | 1);
  ok = ok && BN_bin2bn(serial, sizeof serial, number) != NULL &&
       BN_to_ASN1_INTEGER(number, X509_get_serialNumber(certificate)) != NULL &&
       X509_set_version(certificate, X509_VERSION_3) &&
       X509_NAME_add_entry_by_txt(X509_get_subject_name(certificate), "CN", MBSTRING_UTF8, (const uint8_t *)"WebRTC", -1,
                                  -1, 0) &&
       X509_set_issuer_name(certificate, X509_get_subject_name(certificate)) &&
       ASN1_TIME_set_posix(X509_getm_notBefore(certificate), now - DAY) != NULL &&
       ASN1_TIME_set_posix(X509_getm_notAfter(certificate), now + 30 * DAY) != NULL &&
       X509_set_pubkey(certificate, key) && X509_sign(certificate, key, EVP_sha256()) > 0;
  BN_free(number);
  if (ok) return certificate;
  X509_free(certificate);
  return NULL;
}

// The peer signs with its certificate's key, which is checked with the handshake; whose key that is, only the hash its
// offer named can say.
static enum ssl_verify_result_t verify(SSL *ssl, uint8_t *alert) {
  itc_dtls *s = SSL_get_app_data(ssl);
  const STACK_OF(CRYPTO_BUFFER) *chain = SSL_get0_peer_certificates(ssl);
  uint8_t digest[SHA256_DIGEST_LENGTH];
  if (chain != NULL && sk_CRYPTO_BUFFER_num(chain) > 0) {
    const CRYPTO_BUFFER *leaf = sk_CRYPTO_BUFFER_value(chain, 0);
    if (SHA256(CRYPTO_BUFFER_data(leaf), CRYPTO_BUFFER_len(leaf), digest) != NULL &&
        CRYPTO_memcmp(digest, s->expected, sizeof digest) == 0)
      return ssl_verify_ok;
  }
  s->stranger = 1;
  *alert = SSL_AD_BAD_CERTIFICATE;
  return ssl_verify_invalid;
}

// AWS-LC hands this callback no session, so each call into a session says the time first. One thread runs one call at a
// time, and the value never outlives it.
#if defined(_MSC_VER)
static __declspec(thread) uint64_t clock_now;
#else
static _Thread_local uint64_t clock_now;
#endif

static void read_clock(const SSL *ssl, struct timeval *out) {
  (void)ssl;
  out->tv_sec = (long)(clock_now / 1000000000u);
  out->tv_usec = (long)(clock_now % 1000000000u / 1000u);
}

static itc_dtls *enter(uint64_t handle) {
  itc_dtls *s = of(handle);
  clock_now = s->now;
  return s;
}

static int configure(itc_dtls *s) {
  EVP_PKEY *key = new_key();
  s->certificate = key == NULL ? NULL : new_certificate(key);
  uint8_t *der = NULL;
  int der_len = s->certificate == NULL ? 0 : i2d_X509(s->certificate, &der);
  int ok = der_len > 0 && SHA256(der, (size_t)der_len, s->fingerprint) != NULL;
  OPENSSL_free(der);
  s->ctx = ok ? SSL_CTX_new(DTLS_method()) : NULL;
  s->transport = ok ? BIO_meth_new(BIO_TYPE_SOURCE_SINK, "datagrams") : NULL;
  ok = s->ctx != NULL && s->transport != NULL && BIO_meth_set_read(s->transport, transport_read) &&
       BIO_meth_set_write(s->transport, transport_write) && BIO_meth_set_ctrl(s->transport, transport_control) &&
       SSL_CTX_set_min_proto_version(s->ctx, DTLS1_2_VERSION) && SSL_CTX_set_max_proto_version(s->ctx, DTLS1_2_VERSION) &&
       SSL_CTX_use_certificate(s->ctx, s->certificate) && SSL_CTX_use_PrivateKey(s->ctx, key) &&
       // Forward secret and authenticated encryption, which is all any browser offers for WebRTC today.
       SSL_CTX_set_strict_cipher_list(s->ctx,
                                      "ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:"
                                      "ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-AES128-GCM-SHA256:"
                                      "ECDHE-RSA-AES256-GCM-SHA384:ECDHE-RSA-CHACHA20-POLY1305") &&
       SSL_CTX_set1_groups_list(s->ctx, "X25519:P-256:P-384") &&
       // This one answers 0 for success.
       SSL_CTX_set_tlsext_use_srtp(s->ctx, "SRTP_AEAD_AES_256_GCM:SRTP_AEAD_AES_128_GCM:SRTP_AES128_CM_SHA1_80") == 0;
  if (ok) {
    SSL_CTX_set_custom_verify(s->ctx, SSL_VERIFY_PEER | SSL_VERIFY_FAIL_IF_NO_PEER_CERT, verify);
    SSL_CTX_set_current_time_cb(s->ctx, read_clock);
    SSL_CTX_set_session_cache_mode(s->ctx, SSL_SESS_CACHE_OFF);
    SSL_CTX_set_options(s->ctx, SSL_OP_NO_TICKET | SSL_OP_NO_QUERY_MTU);
  }
  EVP_PKEY_free(key);
  return ok;
}

uint64_t itc_dtls_new(uint32_t mtu) {
  itc_dtls *s = OPENSSL_zalloc(sizeof *s);
  if (s == NULL) return 0;
  s->mtu = mtu;
  if (configure(s)) return (uint64_t)(uintptr_t)s;
  ERR_clear_error();
  itc_dtls_free((uint64_t)(uintptr_t)s);
  return 0;
}

void itc_dtls_free(uint64_t session) {
  itc_dtls *s = of(session);
  if (s == NULL) return;
  SSL_free(s->ssl);
  SSL_CTX_free(s->ctx);
  BIO_meth_free(s->transport);
  X509_free(s->certificate);
  OPENSSL_free(s->out);
  // What it held may be plaintext.
  OPENSSL_cleanse(s, sizeof *s);
  OPENSSL_free(s);
}

int32_t itc_dtls_fingerprint(uint64_t session, uint8_t *out, size_t out_len) {
  if (out_len != SHA256_DIGEST_LENGTH) return 0;
  memcpy(out, of(session)->fingerprint, out_len);
  return 1;
}

int32_t itc_dtls_start(uint64_t session, int32_t client, const uint8_t *expected, size_t expected_len) {
  itc_dtls *s = enter(session);
  if (s->ssl != NULL || expected_len != sizeof s->expected) return 0;
  memcpy(s->expected, expected, expected_len);
  s->ssl = SSL_new(s->ctx);
  BIO *bio = s->ssl == NULL ? NULL : BIO_new(s->transport);
  if (bio == NULL) {
    SSL_free(s->ssl);
    s->ssl = NULL;
    ERR_clear_error();
    return 0;
  }
  BIO_set_data(bio, s);
  BIO_set_init(bio, 1);
  SSL_set_app_data(s->ssl, s);
  // The session's from here, for reading and writing both.
  SSL_set_bio(s->ssl, bio, bio);
  if (client)
    SSL_set_connect_state(s->ssl);
  else
    SSL_set_accept_state(s->ssl);
  return SSL_set_mtu(s->ssl, s->mtu);
}

void itc_dtls_clock(uint64_t session, uint64_t now) { of(session)->now = now; }

// ---- Datagrams and records -------------------------------------------------------------------------------------------

static int32_t fail(itc_dtls *s, int error) {
  if (!s->failed) {
    uint32_t code = ERR_peek_error();
    s->reason = s->stranger                 ? "the peer's certificate is not the one its description names"
                : error == SSL_ERROR_SYSCALL ? "the transport failed"
                : code == 0                  ? NULL
                                             : ERR_reason_error_string(code);
  }
  s->failed = 1;
  ERR_clear_error();
  return -1;
}

int32_t itc_dtls_feed(uint64_t session, const uint8_t *datagram, size_t datagram_len) {
  itc_dtls *s = of(session);
  if (datagram_len > sizeof s->in) return 0;
  if (datagram_len != 0) memcpy(s->in, datagram, datagram_len);
  s->in_len = datagram_len;
  return 1;
}

int32_t itc_dtls_step(uint64_t session) {
  itc_dtls *s = enter(session);
  if (s->failed) return -1;
  if (s->ssl == NULL) return 0;
  ERR_clear_error();
  int answer = SSL_do_handshake(s->ssl);
  if (answer == 1) return 1;
  int error = SSL_get_error(s->ssl, answer);
  if (error == SSL_ERROR_WANT_READ || error == SSL_ERROR_WANT_WRITE) return 0;
  return fail(s, error);
}

int32_t itc_dtls_read(uint64_t session, uint8_t *out, size_t out_len, uint64_t *got) {
  itc_dtls *s = enter(session);
  *got = 0;
  if (s->failed) return -1;
  if (s->ssl == NULL || SSL_in_init(s->ssl) || out_len == 0) return 0;
  ERR_clear_error();
  int count = SSL_read(s->ssl, out, out_len < DATAGRAM_MAX ? (int)out_len : DATAGRAM_MAX);
  if (count > 0) {
    *got = (uint64_t)count;
    return 0;
  }
  int error = SSL_get_error(s->ssl, count);
  if (error == SSL_ERROR_WANT_READ || error == SSL_ERROR_WANT_WRITE) return 0;
  if (error == SSL_ERROR_ZERO_RETURN) return -2;
  return fail(s, error);
}

int32_t itc_dtls_write(uint64_t session, const uint8_t *plain, size_t plain_len) {
  itc_dtls *s = enter(session);
  if (s->failed || s->ssl == NULL || SSL_in_init(s->ssl) || plain_len == 0 || plain_len > 16384) return 0;
  ERR_clear_error();
  int count = SSL_write(s->ssl, plain, (int)plain_len);
  if (count == (int)plain_len) return 1;
  int error = SSL_get_error(s->ssl, count);
  if (error != SSL_ERROR_WANT_READ && error != SSL_ERROR_WANT_WRITE) fail(s, error);
  ERR_clear_error();
  return 0;
}

uint64_t itc_dtls_next(uint64_t session, uint8_t *out, size_t out_len) {
  itc_dtls *s = of(session);
  if (s->out_start == s->out_end) return 0;
  const uint8_t *at = s->out + s->out_start;
  size_t len = (size_t)at[0] << 8 | at[1];
  if (out_len < len) return len;
  memcpy(out, at + 2, len);
  s->out_start += len + 2;
  return len;
}

// ---- Times -------------------------------------------------------------------------------------------------------------

int32_t itc_dtls_wait(uint64_t session, uint64_t *nanoseconds) {
  itc_dtls *s = enter(session);
  struct timeval left;
  if (s->failed || s->ssl == NULL || !DTLSv1_get_timeout(s->ssl, &left)) return 0;
  *nanoseconds = (uint64_t)left.tv_sec * 1000000000u + (uint64_t)left.tv_usec * 1000u;
  return 1;
}

int32_t itc_dtls_expire(uint64_t session) {
  itc_dtls *s = enter(session);
  if (s->failed) return -1;
  if (s->ssl == NULL) return 0;
  ERR_clear_error();
  int answer = DTLSv1_handle_timeout(s->ssl);
  return answer < 0 ? fail(s, SSL_ERROR_SSL) : answer;
}

int32_t itc_dtls_goodbye(uint64_t session) {
  itc_dtls *s = enter(session);
  if (s->failed || s->ssl == NULL || SSL_in_init(s->ssl)) return 0;
  ERR_clear_error();
  int ok = SSL_shutdown(s->ssl) >= 0;
  ERR_clear_error();
  return ok;
}

// ---- What SRTP takes from it --------------------------------------------------------------------------------------------

uint16_t itc_dtls_srtp_profile(uint64_t session) {
  itc_dtls *s = of(session);
  if (s->failed || s->ssl == NULL || SSL_in_init(s->ssl)) return 0;
  const SRTP_PROTECTION_PROFILE *profile = SSL_get_selected_srtp_profile(s->ssl);
  return profile == NULL ? 0 : (uint16_t)profile->id;
}

int32_t itc_dtls_srtp_keys(uint64_t session, uint8_t *out, size_t out_len) {
  static const char label[] = "EXTRACTOR-dtls_srtp";
  itc_dtls *s = of(session);
  if (s->failed || s->ssl == NULL || SSL_in_init(s->ssl)) return 0;
  int ok = SSL_export_keying_material(s->ssl, out, out_len, label, sizeof label - 1, NULL, 0, 0);
  ERR_clear_error();
  return ok;
}

uint64_t itc_dtls_fault(uint64_t session, uint8_t *out, size_t out_len) {
  itc_dtls *s = of(session);
  if (!s->failed) return 0;
  const char *reason = s->reason == NULL ? "no reason given" : s->reason;
  size_t len = strlen(reason);
  if (len > out_len) len = out_len;
  if (len != 0) memcpy(out, reason, len);
  return len;
}
