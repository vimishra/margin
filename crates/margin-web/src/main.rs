//! Margin in a browser: the local server on its own, at http://localhost:4321.
//!
//! The notes folder is VAULT_DIR if given, else the folder chosen in the desktop app, else ./vault. PORT changes the
//! port; MARGIN_DATA_DIR moves version history and the trash (tests use a scratch folder). `--api` serves only the
//! API, for `npm run dev`, where Vite serves the page and passes the rest on.
use margin_server::{app_folder, desktop_vault, start, Options};
use std::path::PathBuf;

#[tokio::main]
async fn main() {
    let vault = std::env::var("VAULT_DIR").map(PathBuf::from).ok().or_else(desktop_vault).unwrap_or_else(|| PathBuf::from("vault"));
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(4321);
    let data = std::env::var("MARGIN_DATA_DIR").map(PathBuf::from).unwrap_or_else(|_| app_folder());
    let api_only = std::env::args().any(|a| a == "--api");
    match start(Options { vault, data, port, api_only }).await {
        Ok(running) => {
            if !api_only {
                println!("\n  Margin is running at http://localhost:{}", running.addr.port());
            }
            println!("  Notes folder: {}\n", running.vault.display());
        }
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            eprintln!("\n  Port {} is already in use. Margin is probably already running at http://localhost:{}", port, port);
            eprintln!("  Open that address, stop the other copy, or pick another port: PORT={} npm run serve\n", port + 1);
            std::process::exit(1);
        }
        Err(e) => {
            eprintln!("\n  Margin could not start: {}\n", e);
            std::process::exit(1);
        }
    }
    tokio::signal::ctrl_c().await.ok();
}
