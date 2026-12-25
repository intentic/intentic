//! The engine is no part of the program: whoever starts it says where one is, as the system's loader is told of a library
//! (`LD_LIBRARY_PATH`).

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    // The engine's own libraries are looked for as it starts, not as this is made.
    println!("cargo::rustc-link-arg-bins=-Wl,--allow-shlib-undefined");
}
