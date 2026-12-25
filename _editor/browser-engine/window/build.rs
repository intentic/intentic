//! The engine lies beside the program, wherever that is put.

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rustc-link-arg-bins=-Wl,-rpath,$ORIGIN");
    // The engine's own libraries are looked for as it starts, not as this is made.
    println!("cargo::rustc-link-arg-bins=-Wl,--allow-shlib-undefined");
}
