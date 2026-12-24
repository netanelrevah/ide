use std::path::Path;

fn main() {
    embed_page_files();
    set_version();
    tauri_build::build()
}

/// `IDE_VERSION`: as given (a local release's canary), else package.json's, which Tauri's config reads too.
fn set_version() {
    println!("cargo:rerun-if-env-changed=IDE_VERSION");
    println!("cargo:rerun-if-changed=../package.json");
    let version = std::env::var("IDE_VERSION").unwrap_or_else(|_| {
        let package: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string("../package.json").unwrap()).unwrap();
        package["version"].as_str().expect("package.json's version").to_owned()
    });
    println!("cargo:rustc-env=IDE_VERSION={version}");
}

/// `dist/`'s files into the binary, for `ide server run` to serve without Tauri: `PAGE_FILES`, `(path, bytes)` pairs.
fn embed_page_files() {
    let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
    println!("cargo:rerun-if-changed={}", dist.display());
    let mut files = Vec::new();
    collect_files(&dist, &mut files);
    let entries: String = files
        .iter()
        .map(|file| {
            let path = file.strip_prefix(&dist).unwrap().to_string_lossy().replace('\\', "/");
            format!("(\"/{path}\", include_bytes!({:?})),\n", file.canonicalize().unwrap())
        })
        .collect();
    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).join("page_files.rs");
    std::fs::write(
        out,
        format!("pub static PAGE_FILES: &[(&str, &[u8])] = &[\n{entries}];\n"),
    )
    .unwrap();
}

fn collect_files(folder: &Path, files: &mut Vec<std::path::PathBuf>) {
    for entry in std::fs::read_dir(folder).expect("dist/ built: npm run build") {
        let path = entry.unwrap().path();
        if path.is_dir() {
            collect_files(&path, files)
        } else {
            files.push(path)
        }
    }
}
