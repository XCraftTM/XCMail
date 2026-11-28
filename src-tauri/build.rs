use std::{env, fs, path::PathBuf};

/// The app's own Google OAuth client ("Desktop app" JSON from the Cloud Console), compiled
/// into the binary so users can sign in without creating one. The file is not in git:
/// put it at src-tauri/google-client.embedded.json or point XCMAIL_GOOGLE_CLIENT_JSON at it.
/// Without it the app builds as before and asks for an imported client.
/// For an installed (desktop) app the client secret is not confidential (Google's docs);
/// the login is protected by PKCE.
fn main() {
    println!("cargo:rustc-check-cfg=cfg(embedded_client)");
    println!("cargo:rerun-if-env-changed=XCMAIL_GOOGLE_CLIENT_JSON");
    println!("cargo:rerun-if-changed=google-client.embedded.json");

    let source = env::var_os("XCMAIL_GOOGLE_CLIENT_JSON")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("google-client.embedded.json"));
    if source.exists() {
        let json = fs::read_to_string(&source).expect("OAuth-Client-JSON nicht lesbar");
        assert!(
            json.contains("\"installed\""),
            "{} ist kein Desktop-App-OAuth-Client (\"installed\" fehlt)",
            source.display()
        );
        let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("google-client.embedded.json");
        fs::write(out, json).expect("OAuth-Client-JSON konnte nicht kopiert werden");
        println!("cargo:rustc-cfg=embedded_client");
    } else {
        println!("cargo:warning=Kein eingebauter Google-OAuth-Client ({}): Nutzer müssen eine google-client.json importieren.", source.display());
    }

    tauri_build::build()
}
