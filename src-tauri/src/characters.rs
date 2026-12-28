use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const README: &str = r#"# Comphi custom characters

Drop a folder per character here, e.g. `characters/ayumu/`.
Each folder needs a Live2D Cubism 4 model: `*.model3.json`, `.moc3`, textures, expressions and motions.

Optional `character.json` in the folder (relative paths inside the folder):

```json
{
  "name": "Ayumu",
  "model": "ayumu.model3.json",
  "credit": "Philia Space",
  "tuning": { "scale": 1.0, "offsetX": 0, "offsetY": 0 },
  "states": {
    "idle": { "motions": [], "expressions": ["exp_01"] },
    "walk": { "motions": [], "expressions": [] },
    "think": { "motions": ["think"], "expressions": ["exp_03"] },
    "talk": { "motions": ["talk"], "expressions": ["exp_smile"] },
    "listen": { "expressions": ["exp_02"] },
    "sleep": { "expressions": ["exp_sleep"] }
  },
  "reactions": [
    { "motions": ["wave"], "expressions": ["exp_smile"] },
    { "motions": ["laugh"], "expressions": ["exp_laugh"] }
  ]
}
```

Motion names are the labels shown in Comphi's dev panel (file name without `.motion3.json`,
with `mtnBody_` / `mtnFace_` prefixes shortened to `wave` / `face:talk`).
Expression names are the `Name` fields in `model3.json` (e.g. `exp_smile`).
Without `character.json`, Comphi uses the first `*.model3.json` and maps states heuristically.
"#;

fn characters_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("data dir: {e}"))?
        .join("characters");
    fs::create_dir_all(&root).map_err(|e| format!("create characters dir: {e}"))?;
    let readme = root.join("README.md");
    if !readme.exists() {
        let _ = fs::write(&readme, README);
    }
    Ok(root)
}

#[derive(Serialize)]
struct CustomCharacterInfo {
    id: String,
    name: String,
    model: Option<String>,
    has_manifest: bool,
}

#[derive(Serialize)]
pub struct CharactersList {
    dir: String,
    characters: Vec<CustomCharacterInfo>,
}

#[derive(Serialize)]
pub struct CharacterFile {
    path: String,
    mime: String,
    data: String,
}

#[derive(Serialize)]
pub struct CharacterBundle {
    manifest: Option<Value>,
    files: Vec<CharacterFile>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn find_model_file(dir: &Path) -> Option<String> {
    fn walk(base: &Path, dir: &Path, out: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(base, &path, out);
            } else if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.ends_with(".model3.json") {
                    if let Ok(rel) = path.strip_prefix(base) {
                        out.push(rel.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
        }
    }
    let mut found = Vec::new();
    walk(dir, dir, &mut found);
    found.sort();
    found.into_iter().next()
}

fn mime_for(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".wav") {
        "audio/wav"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else {
        "application/octet-stream"
    }
}

fn collect_files(base: &Path, dir: &Path, out: &mut Vec<CharacterFile>) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("read dir {}: {e}", dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        if name == "character.json" || name == "README.md" || name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_files(base, &path, out)?;
        } else {
            let rel = path
                .strip_prefix(base)
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            let bytes = fs::read(&path).map_err(|e| format!("read {rel}: {e}"))?;
            out.push(CharacterFile {
                path: rel.clone(),
                mime: mime_for(&rel).to_string(),
                data: STANDARD.encode(bytes),
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub fn list_custom_characters(app: AppHandle) -> Result<CharactersList, String> {
    let root = characters_root(&app)?;
    let mut characters = Vec::new();
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(id) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
            if !valid_id(&id) {
                continue;
            }
            let manifest_path = path.join("character.json");
            let (manifest, has_manifest) = match fs::read_to_string(&manifest_path) {
                Ok(text) => match serde_json::from_str::<Value>(&text) {
                    Ok(value) => (Some(value), true),
                    Err(_) => (None, true),
                },
                Err(_) => (None, false),
            };
            let manifest_model = manifest
                .as_ref()
                .and_then(|m| m.get("model"))
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let model = manifest_model.or_else(|| find_model_file(&path));
            let name = manifest
                .as_ref()
                .and_then(|m| m.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            characters.push(CustomCharacterInfo {
                id,
                name,
                model,
                has_manifest,
            });
        }
    }
    characters.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(CharactersList {
        dir: root.to_string_lossy().to_string(),
        characters,
    })
}

#[tauri::command]
pub fn load_custom_character(app: AppHandle, id: String) -> Result<CharacterBundle, String> {
    if !valid_id(&id) {
        return Err("invalid character id".into());
    }
    let root = characters_root(&app)?;
    let dir = root.join(&id);
    let canonical_root = fs::canonicalize(&root).map_err(|e| e.to_string())?;
    let canonical_dir = fs::canonicalize(&dir).map_err(|e| format!("character '{id}' not found: {e}"))?;
    if !canonical_dir.starts_with(&canonical_root) {
        return Err("invalid character path".into());
    }
    if !canonical_dir.is_dir() {
        return Err(format!("character '{id}' is not a folder"));
    }

    let manifest_path = canonical_dir.join("character.json");
    let manifest = fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok());

    let mut files = Vec::new();
    collect_files(&canonical_dir, &canonical_dir, &mut files)?;
    if files.len() > 400 {
        return Err("character folder has too many files (max 400)".into());
    }
    Ok(CharacterBundle { manifest, files })
}
