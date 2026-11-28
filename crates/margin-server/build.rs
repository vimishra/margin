// The built page (dist/, made by `vite build`, not checked in) is embedded in the server. On a fresh checkout it
// is not there yet, and the embedding refuses a folder that does not exist, so `npm run dev`, `cargo check` and
// `cargo test` failed before anything had been built. An empty folder is enough: the server then answers
// "No build found" for the page, and the API works as usual.
use std::path::Path;

fn main() {
    let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../dist");
    if !dist.exists() {
        std::fs::create_dir_all(&dist).expect("create dist/");
    }
    // Rebuild when the page is built again, including the first build into a folder that was empty.
    println!("cargo:rerun-if-changed=../../dist");
    println!("cargo:rerun-if-changed=build.rs");
}
