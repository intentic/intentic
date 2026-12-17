# Applied to every app that carries this library. OkHttp and AndroidX ship their own consumer rules, and nothing here
# reflects on this library's classes; these only quiet warnings about optional TLS providers and BouncyCastle's
# references to JDK classes Android lacks.
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
