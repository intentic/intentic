//! The edge's own TLS: one wildcard certificate in the slot both tunnel ends share (`relay::tls`), swapped in place
//! when a fresh one arrives, so a renewal never restarts a listener or drops a connection. A name under a sandbox's own
//! domain is answered with that domain's certificate instead (`own_domains::Certificates`).

pub use relay::tls::{CertificateSlot, acceptor};
