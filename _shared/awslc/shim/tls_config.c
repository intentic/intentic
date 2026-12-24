#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <openssl/base64.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/mem.h>
#include <openssl/nid.h>
#include <openssl/pem.h>
#include <openssl/pool.h>
#include <openssl/rsa.h>
#include <openssl/sha.h>
#include <openssl/x509v3.h>

#include "tls_internal.h"

// ---- A lock -----------------------------------------------------------------------------------------------------

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
typedef SRWLOCK lock;
static void lock_init(lock *l) { InitializeSRWLock(l); }
#define LOCK_READY SRWLOCK_INIT
static void lock_take(lock *l) { AcquireSRWLockExclusive(l); }
static void lock_give(lock *l) { ReleaseSRWLockExclusive(l); }
static void lock_end(lock *l) { (void)l; }
#else
#include <pthread.h>
typedef pthread_mutex_t lock;
#define LOCK_READY PTHREAD_MUTEX_INITIALIZER
static void lock_init(lock *l) { pthread_mutex_init(l, NULL); }
static void lock_take(lock *l) { pthread_mutex_lock(l); }
static void lock_give(lock *l) { pthread_mutex_unlock(l); }
static void lock_end(lock *l) { pthread_mutex_destroy(l); }
#endif

static void hold(int *holders) { __atomic_fetch_add(holders, 1, __ATOMIC_RELAXED); }
// Whether that was the last holder.
static int let_go(int *holders) { return __atomic_sub_fetch(holders, 1, __ATOMIC_ACQ_REL) == 0; }

// ---- Certificate slots ------------------------------------------------------------------------------------------

typedef struct {
  int holders;
  CRYPTO_BUFFER **chain;
  size_t count;
  EVP_PKEY *key;
} identity;

typedef struct {
  int holders;
  lock guard;
  identity *held;
} slot;

typedef struct {
  char *name;
  slot *slot;
} named_slot;

struct itc_tls_names {
  int holders;
  lock guard;
  // For every name no entry is for.
  slot *any;
  // In the order of their names, which are lower-case.
  named_slot *entries;
  size_t count, room;
};

struct itc_tls_constraint {
  X509 *root;
  NAME_CONSTRAINTS *names;
};

static void identity_drop(identity *id) {
  if (id == NULL || !let_go(&id->holders)) return;
  for (size_t i = 0; i < id->count; i++) CRYPTO_BUFFER_free(id->chain[i]);
  free(id->chain);
  EVP_PKEY_free(id->key);
  free(id);
}

static identity *slot_identity(slot *s) {
  lock_take(&s->guard);
  identity *id = s->held;
  if (id != NULL) hold(&id->holders);
  lock_give(&s->guard);
  return id;
}

static void slot_set(slot *s, identity *id) {
  lock_take(&s->guard);
  identity *before = s->held;
  s->held = id;
  lock_give(&s->guard);
  identity_drop(before);
}

static void slot_drop(slot *s) {
  if (s == NULL || !let_go(&s->holders)) return;
  identity_drop(s->held);
  lock_end(&s->guard);
  free(s);
}

static slot *as_slot(uint64_t handle) { return (slot *)(uintptr_t)handle; }

uint64_t itc_tls_slot_new(void) {
  slot *s = calloc(1, sizeof *s);
  if (s == NULL) return 0;
  s->holders = 1;
  lock_init(&s->guard);
  return (uint64_t)(uintptr_t)s;
}

void itc_tls_slot_share(uint64_t handle) { hold(&as_slot(handle)->holders); }

void itc_tls_slot_release(uint64_t handle) { slot_drop(as_slot(handle)); }

void itc_tls_slot_clear(uint64_t handle) { slot_set(as_slot(handle), NULL); }

int32_t itc_tls_slot_present(uint64_t handle) {
  slot *s = as_slot(handle);
  lock_take(&s->guard);
  int present = s->held != NULL;
  lock_give(&s->guard);
  return present;
}

// Each certificate of a PEM text, in order; anything else in the text is passed over. 0 for a block that does not
// read, and for a `take` that says no.
static int each_certificate(const uint8_t *pem, size_t pem_len, int (*take)(void *, const uint8_t *, size_t), void *arg) {
  if (pem_len > INT32_MAX) return 0;
  BIO *in = BIO_new_mem_buf(pem, (ossl_ssize_t)pem_len);
  int ok = in != NULL;
  while (ok) {
    char *name = NULL, *header = NULL;
    unsigned char *data = NULL;
    long len = 0;
    if (!PEM_read_bio(in, &name, &header, &data, &len)) {
      uint32_t why = ERR_peek_last_error();
      ok = ERR_GET_LIB(why) == ERR_LIB_PEM && ERR_GET_REASON(why) == PEM_R_NO_START_LINE;
      break;
    }
    if (strcmp(name, "CERTIFICATE") == 0) ok = take(arg, data, (size_t)len);
    OPENSSL_free(name);
    OPENSSL_free(header);
    OPENSSL_free(data);
  }
  BIO_free(in);
  ERR_clear_error();
  return ok;
}

static int take_into_chain(void *arg, const uint8_t *der, size_t der_len) {
  identity *id = arg;
  CRYPTO_BUFFER **chain = realloc(id->chain, (id->count + 1) * sizeof *chain);
  if (chain == NULL) return 0;
  id->chain = chain;
  chain[id->count] = CRYPTO_BUFFER_new(der, der_len, NULL);
  if (chain[id->count] == NULL) return 0;
  id->count++;
  return 1;
}

// Never asks for a passphrase: an encrypted key does not read.
static int no_passphrase(char *out, int size, int writing, void *arg) {
  (void)out, (void)size, (void)writing, (void)arg;
  return -1;
}

static int signs_for_tls(EVP_PKEY *key) {
  switch (EVP_PKEY_id(key)) {
    case EVP_PKEY_RSA:
    case EVP_PKEY_ED25519:
      return 1;
    case EVP_PKEY_EC:
      switch (EC_GROUP_get_curve_name(EC_KEY_get0_group(EVP_PKEY_get0_EC_KEY(key)))) {
        case NID_X9_62_prime256v1:
        case NID_secp384r1:
        case NID_secp521r1:
          return 1;
      }
  }
  return 0;
}

static int32_t identity_read(identity *id, const uint8_t *chain, size_t chain_len, const uint8_t *key, size_t key_len) {
  if (!each_certificate(chain, chain_len, take_into_chain, id)) return 1;
  if (id->count == 0) return 2;
  X509 *leaf = X509_parse_from_buffer(id->chain[0]);
  if (leaf == NULL) return 1;
  int32_t wrong = 0;
  BIO *in = key_len > INT32_MAX ? NULL : BIO_new_mem_buf(key, (ossl_ssize_t)key_len);
  id->key = in == NULL ? NULL : PEM_read_bio_PrivateKey(in, NULL, no_passphrase, NULL);
  if (id->key == NULL)
    wrong = 3;
  else if (!signs_for_tls(id->key))
    wrong = 4;
  else if (!X509_check_private_key(leaf, id->key))
    wrong = 5;
  BIO_free(in);
  X509_free(leaf);
  return wrong;
}

int32_t itc_tls_slot_replace(uint64_t handle, const uint8_t *chain, size_t chain_len, const uint8_t *key,
                             size_t key_len) {
  identity *id = calloc(1, sizeof *id);
  if (id == NULL) return 6;
  id->holders = 1;
  int32_t wrong = identity_read(id, chain, chain_len, key, key_len);
  ERR_clear_error();
  if (wrong != 0) {
    identity_drop(id);
    return wrong;
  }
  slot_set(as_slot(handle), id);
  return 0;
}

// ---- Slots by name ----------------------------------------------------------------------------------------------

static struct itc_tls_names *as_names(uint64_t handle) { return (struct itc_tls_names *)(uintptr_t)handle; }

uint64_t itc_tls_names_new(void) {
  struct itc_tls_names *names = calloc(1, sizeof *names);
  if (names == NULL) return 0;
  names->holders = 1;
  lock_init(&names->guard);
  return (uint64_t)(uintptr_t)names;
}

void itc_tls_names_share(uint64_t handle) { hold(&as_names(handle)->holders); }

void itc_tls_names_release(uint64_t handle) {
  struct itc_tls_names *names = as_names(handle);
  if (!let_go(&names->holders)) return;
  for (size_t i = 0; i < names->count; i++) {
    free(names->entries[i].name);
    slot_drop(names->entries[i].slot);
  }
  if (names->any != NULL) slot_drop(names->any);
  free(names->entries);
  lock_end(&names->guard);
  free(names);
}

// The longest name TLS asks for.
#define NAME_MOST 255

// `name` as the entries spell it. 0 for one no entry can be for.
static int name_folded(char out[NAME_MOST + 1], const uint8_t *name, size_t len) {
  if (len == 0 || len > NAME_MOST || memchr(name, 0, len) != NULL) return 0;
  for (size_t i = 0; i < len; i++) out[i] = (char)(name[i] >= 'A' && name[i] <= 'Z' ? name[i] + 32 : name[i]);
  out[len] = 0;
  return 1;
}

// Where the entry of `name` is, or would go.
static size_t name_place(const struct itc_tls_names *names, const char *name, int *found) {
  size_t from = 0, to = names->count;
  *found = 0;
  while (from < to) {
    size_t at = from + (to - from) / 2;
    int order = strcmp(names->entries[at].name, name);
    if (order == 0) {
      *found = 1;
      return at;
    }
    if (order < 0)
      from = at + 1;
    else
      to = at;
  }
  return from;
}

static slot *name_slot(const struct itc_tls_names *names, const char *name) {
  int found;
  size_t at = name_place(names, name, &found);
  return found ? names->entries[at].slot : NULL;
}

// Puts a new entry at its place. 0 without memory.
static int name_enter(struct itc_tls_names *names, size_t at, const char *name, slot *s) {
  if (names->count == names->room) {
    size_t room = names->room == 0 ? 4 : names->room * 2;
    named_slot *entries = realloc(names->entries, room * sizeof *entries);
    if (entries == NULL) return 0;
    names->entries = entries;
    names->room = room;
  }
  size_t size = strlen(name) + 1;
  char *kept = malloc(size);
  if (kept == NULL) return 0;
  memcpy(kept, name, size);
  memmove(names->entries + at + 1, names->entries + at, (names->count - at) * sizeof *names->entries);
  names->entries[at] = (named_slot){kept, s};
  names->count++;
  return 1;
}

int32_t itc_tls_names_present(uint64_t handle, const uint8_t *name, size_t name_len, uint64_t slot_handle) {
  struct itc_tls_names *names = as_names(handle);
  slot *s = as_slot(slot_handle);
  char folded[NAME_MOST + 1];
  if (name_len != 0 && !name_folded(folded, name, name_len)) return 0;
  slot *before = NULL;
  int taken = 1;
  hold(&s->holders);
  lock_take(&names->guard);
  if (name_len == 0) {
    before = names->any;
    names->any = s;
  } else {
    int found;
    size_t at = name_place(names, folded, &found);
    if (found) {
      before = names->entries[at].slot;
      names->entries[at].slot = s;
    } else {
      taken = name_enter(names, at, folded, s);
      if (!taken) before = s;
    }
  }
  lock_give(&names->guard);
  if (before != NULL) slot_drop(before);
  return taken;
}

void itc_tls_names_present_no_more(uint64_t handle, const uint8_t *name, size_t name_len) {
  struct itc_tls_names *names = as_names(handle);
  char folded[NAME_MOST + 1];
  if (!name_folded(folded, name, name_len)) return;
  named_slot gone = {NULL, NULL};
  int found;
  lock_take(&names->guard);
  size_t at = name_place(names, folded, &found);
  if (found) {
    gone = names->entries[at];
    names->count--;
    memmove(names->entries + at, names->entries + at + 1, (names->count - at) * sizeof gone);
  }
  lock_give(&names->guard);
  if (!found) return;
  free(gone.name);
  slot_drop(gone.slot);
}

// What to present to a client that asked for `name`, NULL for one that did not.
static identity *identity_for(struct itc_tls_names *names, const char *name) {
  if (names == NULL) return NULL;
  char asked[NAME_MOST + 1];
  int named = name != NULL && name_folded(asked, (const uint8_t *)name, strlen(name));
  slot *s = NULL;
  lock_take(&names->guard);
  if (named) s = name_slot(names, asked);
  char *rest = named && s == NULL ? strchr(asked, '.') : NULL;
  if (rest != NULL && rest != asked) {
    *--rest = '*';
    s = name_slot(names, rest);
  }
  if (s == NULL) s = names->any;
  identity *id = s == NULL ? NULL : slot_identity(s);
  lock_give(&names->guard);
  return id;
}

// ---- Configurations ---------------------------------------------------------------------------------------------

static lock index_guard = LOCK_READY;
static int session_index = -1;

// Before the first session: every one has a configuration.
static int has_session_index(void) {
  lock_take(&index_guard);
  if (session_index < 0) session_index = SSL_get_ex_new_index(0, NULL, NULL, NULL, NULL);
  int ok = session_index >= 0;
  lock_give(&index_guard);
  return ok;
}

itc_tls_session *itc_tls_session_of(const SSL *ssl) { return SSL_get_ex_data(ssl, session_index); }

int itc_tls_session_attach(itc_tls_session *session) { return SSL_set_ex_data(session->ssl, session_index, session); }

static int present(SSL *ssl, void *arg) {
  itc_tls_config *config = arg;
  identity *id = identity_for(config->names, SSL_get_servername(ssl, TLSEXT_NAMETYPE_host_name));
  if (id == NULL) {
    // A client asked for a certificate it does not have answers with none, and the server decides.
    if (!config->server) return 1;
    itc_tls_session *session = itc_tls_session_of(ssl);
    session->no_certificate = 1;
    return 0;
  }
  int ok = SSL_set_chain_and_key(ssl, id->chain, id->count, id->key, NULL);
  identity_drop(id);
  return ok;
}

static itc_tls_config *as_config(uint64_t handle) { return (itc_tls_config *)(uintptr_t)handle; }

static int32_t answer(int ok) {
  if (!ok) ERR_clear_error();
  return ok ? 1 : 0;
}

static int verify(X509_STORE_CTX *ctx, void *arg);

static int select_alpn(SSL *ssl, const uint8_t **out, uint8_t *out_len, const uint8_t *offered, unsigned offered_len,
                       void *arg) {
  (void)ssl;
  const itc_tls_config *config = arg;
  uint8_t *chosen = NULL;
  if (SSL_select_next_proto(&chosen, out_len, config->alpn, (unsigned)config->alpn_len, offered, offered_len) !=
      OPENSSL_NPN_NEGOTIATED)
    return SSL_TLSEXT_ERR_ALERT_FATAL;
  *out = chosen;
  return SSL_TLSEXT_ERR_OK;
}

// What rustls offers over aws-lc-rs, so a peer sees the same choice as before: forward secrecy and an AEAD, no SHA-1.
static const char *const TLS12_SUITES =
    "[ECDHE-ECDSA-AES256-GCM-SHA384|ECDHE-ECDSA-AES128-GCM-SHA256|ECDHE-ECDSA-CHACHA20-POLY1305|"
    "ECDHE-RSA-AES256-GCM-SHA384|ECDHE-RSA-AES128-GCM-SHA256|ECDHE-RSA-CHACHA20-POLY1305]";
static const uint16_t SIGNATURES[] = {
    SSL_SIGN_ECDSA_SECP384R1_SHA384, SSL_SIGN_ECDSA_SECP256R1_SHA256, SSL_SIGN_ECDSA_SECP521R1_SHA512,
    SSL_SIGN_ED25519,                SSL_SIGN_RSA_PSS_RSAE_SHA512,    SSL_SIGN_RSA_PSS_RSAE_SHA384,
    SSL_SIGN_RSA_PSS_RSAE_SHA256,    SSL_SIGN_RSA_PKCS1_SHA512,       SSL_SIGN_RSA_PKCS1_SHA384,
    SSL_SIGN_RSA_PKCS1_SHA256,
};
enum { SIGNATURE_COUNT = sizeof SIGNATURES / sizeof SIGNATURES[0] };

static int configure(itc_tls_config *config) {
  SSL_CTX *ctx = config->ctx = SSL_CTX_new(TLS_method());
  config->transport = BIO_meth_new(BIO_TYPE_SOURCE_SINK, "session");
  if (ctx == NULL || config->transport == NULL || !itc_tls_transport_methods(config->transport)) return 0;
  // With the server's preference the hybrid group wins whatever order a client lists; the suites are one group of
  // equals, so there a client's order decides, as it does for rustls.
  SSL_CTX_set_options(ctx, SSL_OP_CIPHER_SERVER_PREFERENCE);
  SSL_CTX_set_cert_cb(ctx, present, config);
  if (!SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION) || !SSL_CTX_set_max_proto_version(ctx, TLS1_3_VERSION) ||
      !SSL_CTX_set_strict_cipher_list(ctx, TLS12_SUITES) ||
      !SSL_CTX_set_verify_algorithm_prefs(ctx, SIGNATURES, SIGNATURE_COUNT) ||
      !SSL_CTX_set_signing_algorithm_prefs(ctx, SIGNATURES, SIGNATURE_COUNT))
    return 0;
  if (config->server) return 1;
  X509_VERIFY_PARAM *param = SSL_CTX_get0_param(ctx);
  // Any certificate a caller trusts is an anchor, an intermediate too. As many intermediates as webpki follows. The
  // dates are checked below, where a root's own do not count.
  X509_VERIFY_PARAM_set_flags(param, X509_V_FLAG_PARTIAL_CHAIN | X509_V_FLAG_TRUSTED_FIRST | X509_V_FLAG_NO_CHECK_TIME);
  X509_VERIFY_PARAM_set_depth(param, 6);
  SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER, NULL);
  SSL_CTX_set_cert_verify_callback(ctx, verify, config);
  return 1;
}

uint64_t itc_tls_config_new(int32_t server, uint64_t names) {
  itc_tls_config *config = calloc(1, sizeof *config);
  if (config == NULL || !has_session_index()) {
    free(config);
    return 0;
  }
  if (names != 0) itc_tls_names_share(names);
  config->names = as_names(names);
  config->holders = 1;
  config->server = server;
  if (!answer(configure(config))) {
    itc_tls_config_drop(config);
    return 0;
  }
  return (uint64_t)(uintptr_t)config;
}

void itc_tls_config_retain(itc_tls_config *config) { hold(&config->holders); }

void itc_tls_config_drop(itc_tls_config *config) {
  if (!let_go(&config->holders)) return;
  SSL_CTX_free(config->ctx);
  BIO_meth_free(config->transport);
  free(config->alpn);
  if (config->names != NULL) itc_tls_names_release((uint64_t)(uintptr_t)config->names);
  for (size_t i = 0; i < config->constraint_count; i++) {
    X509_free(config->constraints[i].root);
    NAME_CONSTRAINTS_free(config->constraints[i].names);
  }
  free(config->constraints);
  free(config->denied);
  free(config);
}

void itc_tls_config_share(uint64_t handle) { itc_tls_config_retain(as_config(handle)); }

void itc_tls_config_release(uint64_t handle) { itc_tls_config_drop(as_config(handle)); }

int32_t itc_tls_config_alpn(uint64_t handle, const uint8_t *wire, size_t wire_len) {
  itc_tls_config *config = as_config(handle);
  if (wire_len == 0 || wire_len > UINT16_MAX) return wire_len == 0;
  for (size_t at = 0; at < wire_len; at += 1 + wire[at])
    if (wire[at] == 0 || wire[at] >= wire_len - at) return 0;
  // SSL_CTX_set_alpn_protos answers 0 for success, unlike the rest of the library.
  if (!config->server) return answer(SSL_CTX_set_alpn_protos(config->ctx, wire, wire_len) == 0);
  uint8_t *kept = malloc(wire_len);
  if (kept == NULL) return 0;
  memcpy(kept, wire, wire_len);
  free(config->alpn);
  config->alpn = kept;
  config->alpn_len = wire_len;
  SSL_CTX_set_alpn_select_cb(config->ctx, select_alpn, config);
  return 1;
}

int32_t itc_tls_config_groups(uint64_t handle, const uint16_t *groups, size_t count) {
  return count != 0 && answer(SSL_CTX_set1_group_ids(as_config(handle)->ctx, groups, count));
}

int32_t itc_tls_config_versions(uint64_t handle, uint16_t least, uint16_t most) {
  SSL_CTX *ctx = as_config(handle)->ctx;
  return least >= TLS1_2_VERSION && least <= most &&
         answer(SSL_CTX_set_min_proto_version(ctx, least) && SSL_CTX_set_max_proto_version(ctx, most));
}

void itc_tls_config_trust_anyone(uint64_t handle) { as_config(handle)->trust_anyone = 1; }

void itc_tls_config_clock(uint64_t handle, int64_t now) {
  itc_tls_config *config = as_config(handle);
  config->clock = now;
  config->has_clock = 1;
}

// ---- What a client trusts ---------------------------------------------------------------------------------------

static X509 *parse(const uint8_t *der, size_t der_len) {
  if (der_len > INT32_MAX) return NULL;
  const uint8_t *at = der;
  X509 *cert = d2i_X509(NULL, &at, (long)der_len);
  if (cert != NULL && at == der + der_len) return cert;
  X509_free(cert);
  return NULL;
}

static int trust(itc_tls_config *config, X509 *root) {
  return root != NULL && X509_STORE_add_cert(SSL_CTX_get_cert_store(config->ctx), root);
}

static NAME_CONSTRAINTS *constraint_from(const char *der, size_t der_len) {
  ASN1_OCTET_STRING *value = ASN1_OCTET_STRING_new();
  X509_EXTENSION *extension = NULL;
  if (value != NULL && ASN1_OCTET_STRING_set(value, (const uint8_t *)der, (int)der_len))
    extension = X509_EXTENSION_create_by_NID(NULL, NID_name_constraints, 1, value);
  NAME_CONSTRAINTS *names = extension == NULL ? NULL : X509V3_EXT_d2i(extension);
  X509_EXTENSION_free(extension);
  ASN1_OCTET_STRING_free(value);
  return names;
}

int32_t itc_tls_config_roots_bundled(uint64_t handle) {
  itc_tls_config *config = as_config(handle);
  for (size_t i = 0; i < itc_tls_bundled_root_count; i++) {
    const itc_tls_bundled_root *bundled = &itc_tls_bundled_roots[i];
    uint8_t der[4096];
    size_t der_len = 0, text_len = strlen(bundled->base64);
    X509 *root = text_len / 4 * 3 <= sizeof der && EVP_DecodeBase64(der, &der_len, sizeof der,
                                                                    (const uint8_t *)bundled->base64, text_len)
                     ? parse(der, der_len)
                     : NULL;
    int ok = trust(config, root);
    if (ok && bundled->names != NULL) {
      struct itc_tls_constraint *list =
          realloc(config->constraints, (config->constraint_count + 1) * sizeof *config->constraints);
      if (list != NULL) config->constraints = list;
      NAME_CONSTRAINTS *names = list == NULL ? NULL : constraint_from(bundled->names, bundled->names_len);
      ok = names != NULL;
      if (ok) {
        X509_up_ref(root);
        list[config->constraint_count++] = (struct itc_tls_constraint){root, names};
      }
    }
    X509_free(root);
    if (!ok) {
      ERR_clear_error();
      return -1;
    }
  }
  return (int32_t)itc_tls_bundled_root_count;
}

typedef struct {
  itc_tls_config *config;
  int32_t taken;
} counted;

// One that does not parse is passed over: a machine's bundle holds whatever its owner put there.
static int take_as_root(void *arg, const uint8_t *der, size_t der_len) {
  counted *count = arg;
  X509 *root = parse(der, der_len);
  if (trust(count->config, root)) count->taken++;
  X509_free(root);
  ERR_clear_error();
  return 1;
}

int32_t itc_tls_config_roots_pem(uint64_t handle, const uint8_t *pem, size_t pem_len) {
  counted count = {as_config(handle), 0};
  return each_certificate(pem, pem_len, take_as_root, &count) ? count.taken : -1;
}

int32_t itc_tls_config_root_der(uint64_t handle, const uint8_t *der, size_t der_len, int32_t ca_only) {
  X509 *root = parse(der, der_len);
  int ok = root != NULL && (!ca_only || (X509_check_ca(root) != 0 && X509_check_issued(root, root) == X509_V_OK)) &&
           trust(as_config(handle), root);
  X509_free(root);
  return answer(ok);
}

int32_t itc_tls_config_deny_der(uint64_t handle, const uint8_t *der, size_t der_len) {
  itc_tls_config *config = as_config(handle);
  void *list = realloc(config->denied, (config->denied_count + 1) * sizeof *config->denied);
  if (list == NULL) return 0;
  config->denied = list;
  SHA256(der, der_len, config->denied[config->denied_count++]);
  return 1;
}

// ---- Whether a server is who it was asked to be -----------------------------------------------------------------
// The rules and the order are webpki's, so a certificate the Rust parts take is taken here and one they refuse is
// refused for the same reason: the certificate's own dates, then who vouches for it, then its name.

static int is_denied(const itc_tls_config *config, X509 *cert) {
  uint8_t digest[SHA256_DIGEST_LENGTH];
  unsigned len = 0;
  if (config->denied_count == 0) return 0;
  if (!X509_digest(cert, EVP_sha256(), digest, &len)) return 1;
  for (size_t i = 0; i < config->denied_count; i++)
    if (memcmp(digest, config->denied[i], sizeof digest) == 0) return 1;
  return 0;
}

static int signature_is_strong(const X509 *cert) {
  switch (X509_get_signature_nid(cert)) {
    case NID_sha256WithRSAEncryption:
    case NID_sha384WithRSAEncryption:
    case NID_sha512WithRSAEncryption:
    case NID_rsassaPss:
    case NID_ecdsa_with_SHA256:
    case NID_ecdsa_with_SHA384:
    case NID_ecdsa_with_SHA512:
    case NID_ED25519:
      return 1;
  }
  return 0;
}

static int key_is_strong(X509 *cert) {
  EVP_PKEY *key = X509_get0_pubkey(cert);
  if (key == NULL) return 0;
  int kind = EVP_PKEY_id(key);
  if (kind == EVP_PKEY_RSA || kind == EVP_PKEY_RSA_PSS) return EVP_PKEY_bits(key) >= 2048;
  return signs_for_tls(key);
}

static int64_t now_for(const itc_tls_config *config) { return config->has_clock ? config->clock : (int64_t)time(NULL); }

static int dates_of(const X509 *cert, int64_t *from, int64_t *until) {
  return ASN1_TIME_to_posix(X509_get0_notBefore(cert), from) && ASN1_TIME_to_posix(X509_get0_notAfter(cert), until);
}

static int check_dates(const itc_tls_config *config, const X509 *cert) {
  int64_t from, until, now = now_for(config);
  if (!dates_of(cert, &from, &until)) return X509_V_ERR_ERROR_IN_CERT_NOT_AFTER_FIELD;
  if (from > until || now > until) return X509_V_ERR_CERT_HAS_EXPIRED;
  return now < from ? X509_V_ERR_CERT_NOT_YET_VALID : X509_V_OK;
}

// What webpki refuses and X509_verify_cert takes. `chain` runs from the server's certificate to the root; `which` is
// the one refused.
static int beyond_openssl(const itc_tls_config *config, const STACK_OF(X509) *chain, const X509 **which) {
  size_t count = sk_X509_num(chain);
  X509 *root = sk_X509_value(chain, count - 1);
  for (size_t i = 0; i < count; i++) {
    X509 *cert = sk_X509_value(chain, i);
    *which = cert;
    if (is_denied(config, cert)) return X509_V_ERR_CERT_REJECTED;
    if (!key_is_strong(cert)) return i == 0 ? X509_V_ERR_EE_KEY_TOO_SMALL : X509_V_ERR_CA_KEY_TOO_SMALL;
    // A root is a key somebody decided to trust: neither its own signature nor its dates count.
    if (i + 1 == count) break;
    if (!signature_is_strong(cert)) return X509_V_ERR_CA_MD_TOO_WEAK;
    int wrong = check_dates(config, cert);
    if (wrong != X509_V_OK) return wrong;
  }
  for (size_t i = 0; i < config->constraint_count; i++) {
    if (X509_cmp(config->constraints[i].root, root) != 0) continue;
    for (size_t at = 0; at + 1 < count; at++) {
      int wrong = NAME_CONSTRAINTS_check(sk_X509_value(chain, at), config->constraints[i].names);
      if (wrong != X509_V_OK) return wrong;
    }
  }
  return X509_V_OK;
}

// A name stands in the subjectAltName or not at all: the subject's common name counts for nothing.
static int check_name(const itc_tls_session *session, const X509 *leaf) {
  if (session->ip_len != 0)
    return X509_check_ip(leaf, session->ip, session->ip_len, 0) == 1 ? X509_V_OK : X509_V_ERR_IP_ADDRESS_MISMATCH;
  return X509_check_host(leaf, session->name, strlen(session->name), X509_CHECK_FLAG_NEVER_CHECK_SUBJECT, NULL) == 1
             ? X509_V_OK
             : X509_V_ERR_HOSTNAME_MISMATCH;
}

static int refuse(const itc_tls_config *config, const itc_tls_session *session, X509_STORE_CTX *ctx,
                  const X509 **which) {
  X509 *leaf = X509_STORE_CTX_get0_cert(ctx);
  *which = leaf;
  int wrong = check_dates(config, leaf);
  if (wrong != X509_V_OK) return wrong;
  if (X509_get_extension_flags(leaf) & EXFLAG_CA) return X509_V_ERR_INVALID_NON_CA;
  if (X509_verify_cert(ctx) <= 0) {
    wrong = X509_STORE_CTX_get_error(ctx);
    return wrong == X509_V_OK ? X509_V_ERR_UNSPECIFIED : wrong;
  }
  wrong = beyond_openssl(config, X509_STORE_CTX_get0_chain(ctx), which);
  if (wrong != X509_V_OK) return wrong;
  *which = leaf;
  return check_name(session, leaf);
}

// The names a certificate is for, as rustls lists them.
static void write_names(BIO *out, const X509 *leaf) {
  GENERAL_NAMES *names = X509_get_ext_d2i(leaf, NID_subject_alt_name, NULL, NULL);
  size_t count = names == NULL ? 0 : sk_GENERAL_NAME_num(names);
  BIO_printf(out, count == 0 ? "is not valid for any names (according to its subjectAltName extension)"
                             : "is only valid for ");
  for (size_t i = 0; i < count; i++) {
    const GENERAL_NAME *name = sk_GENERAL_NAME_value(names, i);
    if (i > 0) BIO_printf(out, i + 1 < count ? ", " : " or ");
    if (name->type == GEN_DNS) {
      BIO_printf(out, "DnsName(\"%.*s\")", ASN1_STRING_length(name->d.dNSName),
                 (const char *)ASN1_STRING_get0_data(name->d.dNSName));
    } else if (name->type == GEN_IPADD) {
      BIO_printf(out, "IpAddress(");
      const uint8_t *ip = ASN1_STRING_get0_data(name->d.iPAddress);
      int len = ASN1_STRING_length(name->d.iPAddress);
      for (int at = 0; at < len; at++)
        BIO_printf(out, len == 4 ? "%s%d" : "%s%02x", at == 0 ? "" : len == 4 ? "." : at % 2 == 0 ? ":" : "", ip[at]);
      BIO_printf(out, ")");
    } else {
      BIO_printf(out, "Unsupported(0x%02x)", (unsigned)name->type);
    }
  }
  GENERAL_NAMES_free(names);
}

// In rustls's words, which the programs print and people have already met.
static char *in_words(int wrong, const itc_tls_config *config, const itc_tls_session *session, const X509 *cert) {
  BIO *out = BIO_new(BIO_s_mem());
  if (out == NULL) return NULL;
  long long now = now_for(config);
  int64_t from = 0, until = 0;
  dates_of(cert, &from, &until);
  switch (wrong) {
    case X509_V_ERR_CERT_HAS_EXPIRED:
      BIO_printf(out, "certificate expired: verification time %lld (UNIX), but certificate is not valid after %lld "
                 "(%lld seconds ago)", now, (long long)until, now > until ? now - until : 0);
      break;
    case X509_V_ERR_CERT_NOT_YET_VALID:
      BIO_printf(out, "certificate not valid yet: verification time %lld (UNIX), but certificate is not valid before "
                 "%lld (%lld seconds in future)", now, (long long)from, (long long)from - now);
      break;
    case X509_V_ERR_HOSTNAME_MISMATCH:
    case X509_V_ERR_IP_ADDRESS_MISMATCH:
      BIO_printf(out, "certificate not valid for name \"%s\"; certificate ", session->name);
      write_names(out, cert);
      break;
    case X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT:
    case X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT_LOCALLY:
    case X509_V_ERR_UNABLE_TO_VERIFY_LEAF_SIGNATURE:
    case X509_V_ERR_DEPTH_ZERO_SELF_SIGNED_CERT:
    case X509_V_ERR_SELF_SIGNED_CERT_IN_CHAIN:
    case X509_V_ERR_CERT_UNTRUSTED:
      BIO_printf(out, "UnknownIssuer");
      break;
    case X509_V_ERR_CERT_SIGNATURE_FAILURE:
      BIO_printf(out, "BadSignature");
      break;
    case X509_V_ERR_INVALID_NON_CA:
      BIO_printf(out, "CaUsedAsEndEntity");
      break;
    case X509_V_ERR_INVALID_PURPOSE:
      BIO_printf(out, "certificate does not allow extended key usage for server authentication");
      break;
    case X509_V_ERR_EE_KEY_TOO_SMALL:
    case X509_V_ERR_CA_KEY_TOO_SMALL:
      BIO_printf(out, "certificate's key is too short to be trusted");
      break;
    case X509_V_ERR_CA_MD_TOO_WEAK:
      BIO_printf(out, "certificate is signed in a way that is no longer trusted");
      break;
    default:
      BIO_printf(out, "%s", X509_verify_cert_error_string(wrong));
  }
  const uint8_t *text = NULL;
  size_t len = 0;
  char *kept = BIO_mem_contents(out, &text, &len) ? malloc(len + 1) : NULL;
  if (kept != NULL) {
    // The names are the peer's to choose, and this text ends up on somebody's terminal.
    for (size_t i = 0; i < len; i++) kept[i] = text[i] >= ' ' && text[i] < 127 ? (char)text[i] : '?';
    kept[len] = 0;
  }
  BIO_free(out);
  return kept;
}

static int verify(X509_STORE_CTX *ctx, void *arg) {
  const itc_tls_config *config = arg;
  SSL *ssl = X509_STORE_CTX_get_ex_data(ctx, SSL_get_ex_data_X509_STORE_CTX_idx());
  itc_tls_session *session = itc_tls_session_of(ssl);
  const X509 *which = NULL;
  int wrong = config->trust_anyone ? X509_V_OK : refuse(config, session, ctx, &which);
  if (wrong != X509_V_OK) {
    free(session->refusal);
    session->refused = wrong;
    session->refusal = in_words(wrong, config, session, which);
  }
  X509_STORE_CTX_set_error(ctx, wrong);
  return wrong == X509_V_OK;
}
