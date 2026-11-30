// The app's own commands (what the page may ask of the app, src/desktop.ts) are declared here, so the capability in
// capabilities/default.json can allow them for Margin's pages, which come from its built-in server.
const COMMANDS: &[&str] = &[
    "page_ready",
    "set_shortcuts",
    "global_keys_get",
    "global_keys_set",
    "choose_folder",
    "choose_vault",
    "reveal_vault",
    "reveal_file",
    "open_in_editor",
    "print_page",
    "accent_color",
    "set_window_theme",
    "fonts",
    "notify",
    "open_external",
    "open_doc",
    "legacy_storage",
    "context_menu",
];

fn main() {
    // The printable guides (build/Documentation, made by `npm run docs:pdf`, not checked in) are a resource of the
    // bundle, and Tauri refuses a resource folder that does not exist. Only the installer needs them, so an empty
    // folder stands in for `npm run app` on a fresh checkout.
    let guides = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../build/Documentation");
    if !guides.exists() {
        std::fs::create_dir_all(&guides).expect("create build/Documentation");
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))).expect("tauri build");
}
