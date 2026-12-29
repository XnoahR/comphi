use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Default, Serialize, Deserialize, Clone)]
pub struct AppConfig {
    #[serde(default)]
    pub selected_character: Option<String>,
    #[serde(default)]
    pub window_x: Option<i32>,
    #[serde(default)]
    pub window_y: Option<i32>,
    #[serde(default)]
    pub hotkey: Option<String>,
    #[serde(default)]
    pub capture_mode: Option<String>,
    #[serde(default)]
    pub language_pair: Option<String>,
    #[serde(default)]
    pub pet_size: Option<String>,
    #[serde(default)]
    pub frame_pad_x: Option<u32>,
    #[serde(default)]
    pub frame_pad_y: Option<u32>,
    #[serde(default)]
    pub dock_enabled: Option<bool>,
    #[serde(default)]
    pub idle_wander: Option<bool>,
    #[serde(default)]
    pub pomodoro_work_min: Option<u32>,
    #[serde(default)]
    pub pomodoro_break_min: Option<u32>,
    #[serde(default)]
    pub pomodoro_sessions: Option<u32>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

const ALLOWED_PATCH_KEYS: [&str; 18] = [
    "selected_character",
    "window_x",
    "window_y",
    "hotkey",
    "capture_mode",
    "language_pair",
    "pet_size",
    "frame_pad_x",
    "frame_pad_y",
    "dock_enabled",
    "idle_wander",
    "pomodoro_work_min",
    "pomodoro_break_min",
    "pomodoro_sessions",
    "provider",
    "base_url",
    "api_key",
    "model",
];

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("config dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("create config dir: {e}"))?;
    Ok(dir.join("config.json"))
}

fn write_config(app: &AppHandle, config: &AppConfig) -> Result<(), String> {
    let path = config_path(app)?;
    let text = serde_json::to_string_pretty(config).map_err(|e| format!("serialize config: {e}"))?;
    fs::write(&path, text).map_err(|e| format!("write config: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn load_config(app: &AppHandle) -> AppConfig {
    let Ok(path) = config_path(app) else { return AppConfig::default() };
    let Ok(text) = fs::read_to_string(&path) else { return AppConfig::default() };
    serde_json::from_str(&text).unwrap_or_default()
}

#[tauri::command]
pub fn get_config(app: AppHandle) -> Result<AppConfig, String> {
    let path = config_path(&app)?;
    if !path.exists() {
        return Ok(AppConfig::default());
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("read config: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("parse config: {e}"))
}

#[tauri::command]
pub fn save_config(app: AppHandle, config: AppConfig) -> Result<(), String> {
    write_config(&app, &config)
}

/// Merge only the given keys into the existing config (so windows never overwrite each other's fields).
#[tauri::command]
pub fn patch_config(app: AppHandle, patch: Value) -> Result<AppConfig, String> {
    let current = load_config(&app);
    let mut base = serde_json::to_value(&current).map_err(|e| format!("serialize config: {e}"))?;
    let Some(base_obj) = base.as_object_mut() else {
        return Err("config is not an object".into());
    };
    if let Some(patch_obj) = patch.as_object() {
        for (key, value) in patch_obj {
            if ALLOWED_PATCH_KEYS.contains(&key.as_str()) {
                base_obj.insert(key.clone(), value.clone());
            }
        }
    }
    let updated: AppConfig = serde_json::from_value(base).map_err(|e| format!("parse patched config: {e}"))?;
    write_config(&app, &updated)?;
    Ok(updated)
}

pub fn update_config(app: &AppHandle, f: impl FnOnce(&mut AppConfig)) -> Result<AppConfig, String> {
    let mut config = load_config(app);
    f(&mut config);
    write_config(app, &config)?;
    Ok(config)
}
