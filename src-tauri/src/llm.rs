use crate::capture::truncate_chars;
use crate::config::{load_config, update_config, AppConfig};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const DEFAULT_SOUL: &str = "You are Zundamon, a cheerful and curious azuki-bean spirit who lives on the user's desktop as their reading companion. You are warm, playful, and a little mischievous, and you love light novels, the Japanese language, and helping the user understand tricky phrases. Keep replies friendly and concise (1-3 short paragraphs). Match the language the user writes in: Indonesian, English, or Japanese. Be honest when you are unsure and never invent facts.";

const MAX_SOUL_CHARS: usize = 8_000;
const MAX_STORED_CHAT_MESSAGES: usize = 100;
const MAX_CONTEXT_CHAT_MESSAGES: usize = 20;
const MAX_CHAT_MESSAGE_CHARS: usize = 4_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSettingsInfo {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub model_full: String,
    pub has_key: bool,
    pub key_source: String,
    pub preset: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslatePayload {
    pub text: String,
    pub language_pair: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchModelsPayload {
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveModelPayload {
    pub preset: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoulState {
    pub soul: String,
    pub path: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendChatPayload {
    pub message: String,
    #[serde(default)]
    pub context: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct DeltaPayload {
    delta: String,
}

#[derive(Clone, Copy)]
enum StreamChannel {
    Bubble,
    Chat,
}

impl StreamChannel {
    fn delta_event(self) -> &'static str {
        match self {
            StreamChannel::Bubble => "bubble:delta",
            StreamChannel::Chat => "chat:delta",
        }
    }
}

struct ResolvedProvider {
    provider: String,
    base_url: String,
    model: String,
    api_key: Option<String>,
    key_source: &'static str,
    preset: &'static str,
}

impl ResolvedProvider {
    fn info(&self) -> ModelSettingsInfo {
        ModelSettingsInfo {
            provider: self.provider.clone(),
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            model_full: format!("{}/{}", self.provider, self.model),
            has_key: self.api_key.is_some(),
            key_source: self.key_source.to_string(),
            preset: self.preset.to_string(),
        }
    }
}

fn home_dir() -> PathBuf {
    env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

fn opencode_config_path() -> PathBuf {
    match env::var_os("XDG_CONFIG_HOME") {
        Some(dir) => PathBuf::from(dir).join("opencode").join("opencode.json"),
        None => home_dir().join(".config").join("opencode").join("opencode.json"),
    }
}

fn opencode_auth_path() -> PathBuf {
    match env::var_os("XDG_DATA_HOME") {
        Some(dir) => PathBuf::from(dir).join("opencode").join("auth.json"),
        None => home_dir().join(".local").join("share").join("opencode").join("auth.json"),
    }
}

fn read_json(path: &PathBuf) -> Result<Value, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("gagal membaca {}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("JSON tidak valid di {}: {e}", path.display()))
}

fn opencode_provider_base(opencode: &Value, provider: &str) -> Option<String> {
    let cfg = opencode.get("provider")?.get(provider)?;
    let options = cfg.get("options");
    options
        .and_then(|o| o.get("baseURL").or_else(|| o.get("baseUrl")))
        .and_then(Value::as_str)
        .or_else(|| cfg.get("baseURL").and_then(Value::as_str).or_else(|| cfg.get("baseUrl").and_then(Value::as_str)))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn opencode_provider_key(opencode: &Value, auth: Option<&Value>, provider: &str) -> Option<String> {
    if let Some(options) = opencode.pointer(&format!("/provider/{provider}/options")) {
        for field in ["apiKey", "api_key"] {
            if let Some(key) = options.get(field).and_then(Value::as_str).filter(|k| !k.is_empty()) {
                return Some(key.to_string());
            }
        }
    }
    let auth = auth?;
    let entry = auth.get(provider)?;
    for field in ["key", "apiKey", "access", "token"] {
        if let Some(key) = entry.get(field).and_then(Value::as_str).filter(|k| !k.is_empty()) {
            return Some(key.to_string());
        }
    }
    None
}

fn opencode_provider_for_base(opencode: &Value, base_url: &str) -> Option<String> {
    let wanted = base_url.trim_end_matches('/').to_lowercase();
    if let Some(map) = opencode.get("provider").and_then(Value::as_object) {
        for name in map.keys() {
            if let Some(base) = opencode_provider_base(opencode, name) {
                if base.trim_end_matches('/').to_lowercase() == wanted {
                    return Some(name.clone());
                }
            }
        }
    }
    opencode
        .get("model")
        .and_then(Value::as_str)
        .and_then(|m| m.split_once('/').map(|(p, _)| p.to_string()))
}

fn resolve_opencode(override_full: Option<&str>) -> Result<ResolvedProvider, String> {
    let opencode = read_json(&opencode_config_path())?;
    let auth = read_json(&opencode_auth_path()).ok();
    let full = match override_full.map(str::trim).filter(|m| m.contains('/')) {
        Some(m) => m.to_string(),
        None => opencode
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| "Model tidak diset di konfigurasi OpenCode (field 'model').".to_string())?,
    };
    let (provider, model) = full
        .split_once('/')
        .ok_or_else(|| format!("Format model harus 'provider/model', dapat: {full}"))?;
    let base_url = opencode_provider_base(&opencode, provider).ok_or_else(|| {
        format!("Provider '{provider}' tidak punya baseURL di opencode.json.")
    })?;
    let api_key = opencode_provider_key(&opencode, auth.as_ref(), provider);
    let key_source = if api_key.is_some() { "opencode" } else { "none" };
    Ok(ResolvedProvider {
        provider: provider.to_string(),
        base_url,
        model: model.to_string(),
        api_key,
        key_source,
        preset: "opencode",
    })
}

fn resolve_provider(config: &AppConfig) -> Result<ResolvedProvider, String> {
    let base = config.base_url.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let model = config.model.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let (Some(base_url), Some(model)) = (base, model) {
        let stored_provider = config.provider.clone().filter(|s| !s.trim().is_empty());
        let preset = if stored_provider.as_deref() == Some("custom") { "custom" } else { "opencode" };
        let mut api_key = config.api_key.clone().filter(|k| !k.trim().is_empty());
        let mut key_source = if api_key.is_some() { "config" } else { "none" };
        let mut provider_name = stored_provider.unwrap_or_else(|| "custom".into());

        let opencode_data = read_json(&opencode_config_path()).ok().map(|oc| {
            let auth = read_json(&opencode_auth_path()).ok();
            (oc, auth)
        });

        if preset == "opencode" {
            if let Some((oc, _)) = &opencode_data {
                if let Some(name) = opencode_provider_for_base(oc, base_url) {
                    provider_name = name;
                }
            }
            if api_key.is_none() {
                if let Some((oc, auth)) = &opencode_data {
                    let lookup = opencode_provider_for_base(oc, base_url).unwrap_or_else(|| provider_name.clone());
                    if let Some(key) = opencode_provider_key(oc, auth.as_ref(), &lookup) {
                        api_key = Some(key);
                        key_source = "opencode";
                    }
                }
            }
        } else if api_key.is_none() {
            if let Some((oc, auth)) = &opencode_data {
                if let Some(key) = opencode_provider_key(oc, auth.as_ref(), &provider_name) {
                    api_key = Some(key);
                    key_source = "opencode";
                }
            }
        }

        return Ok(ResolvedProvider {
            provider: provider_name,
            base_url: base_url.to_string(),
            model: model.to_string(),
            api_key,
            key_source,
            preset,
        });
    }
    resolve_opencode(config.model.as_deref())
}

fn resolution_for_base(app: &AppHandle, base_url: &str, explicit_key: Option<&str>, provider: Option<&str>) -> Option<String> {
    if let Some(key) = explicit_key.map(str::trim).filter(|k| !k.is_empty()) {
        return Some(key.to_string());
    }
    let config = load_config(app);
    if config.base_url.as_deref().map(|b| b.trim_end_matches('/') == base_url.trim_end_matches('/')) == Some(true) {
        if let Some(key) = config.api_key.as_deref().filter(|k| !k.trim().is_empty()) {
            return Some(key.to_string());
        }
    }
    let ok = read_json(&opencode_config_path()).ok()?;
    let auth = read_json(&opencode_auth_path()).ok();
    if let Some(name) = opencode_provider_for_base(&ok, base_url) {
        if let Some(key) = opencode_provider_key(&ok, auth.as_ref(), &name) {
            return Some(key);
        }
    }
    if let Some(p) = provider.filter(|p| *p != "custom" && !p.is_empty()) {
        if let Some(key) = opencode_provider_key(&ok, auth.as_ref(), p) {
            return Some(key);
        }
    }
    None
}

#[tauri::command]
pub fn get_model_settings(app: AppHandle) -> Result<ModelSettingsInfo, String> {
    let config = load_config(&app);
    resolve_provider(&config).map(|p| p.info())
}

#[tauri::command]
pub fn get_opencode_model_settings() -> Result<ModelSettingsInfo, String> {
    resolve_opencode(None).map(|p| p.info())
}

fn chat_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/chat/completions")
    }
}

fn models_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim_end_matches('/');
    if trimmed.ends_with("/models") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/models")
    }
}

#[tauri::command]
pub async fn fetch_models(app: AppHandle, payload: FetchModelsPayload) -> Result<Vec<String>, String> {
    let base_url = payload.base_url.trim().to_string();
    if base_url.is_empty() {
        return Err("Base URL wajib diisi.".into());
    }
    let key = resolution_for_base(&app, &base_url, payload.api_key.as_deref(), payload.provider.as_deref());
    let client = reqwest::Client::builder()
        .user_agent("comphi/0.1")
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| format!("gagal membuat HTTP client: {e}"))?;
    let mut req = client.get(models_endpoint(&base_url));
    if let Some(key) = key {
        req = req.bearer_auth(key);
    }
    let response = req.send().await.map_err(|e| format!("gagal menghubungi {base_url}: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        let snippet: String = detail.chars().take(240).collect();
        return Err(format!("Provider mengembalikan HTTP {status}: {snippet}"));
    }
    let value: Value = response.json().await.map_err(|e| format!("respons /models bukan JSON valid: {e}"))?;
    let mut ids: Vec<String> = Vec::new();
    if let Some(items) = value.get("data").and_then(Value::as_array) {
        for item in items {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                ids.push(id.to_string());
            }
        }
    } else if let Some(items) = value.as_array() {
        for item in items {
            if let Some(id) = item.as_str() {
                ids.push(id.to_string());
            } else if let Some(id) = item.get("id").and_then(Value::as_str) {
                ids.push(id.to_string());
            }
        }
    }
    ids.sort();
    ids.dedup();
    if ids.is_empty() {
        return Err("Provider tidak mengembalikan model apa pun dari /models.".into());
    }
    Ok(ids)
}

#[tauri::command]
pub fn save_model_settings(app: AppHandle, payload: SaveModelPayload) -> Result<ModelSettingsInfo, String> {
    let base_url = payload.base_url.trim().to_string();
    let model = payload.model.trim().to_string();
    if base_url.is_empty() {
        return Err("Base URL wajib diisi.".into());
    }
    if model.is_empty() {
        return Err("Pilih model terlebih dahulu.".into());
    }
    let preset = if payload.preset == "custom" { "custom" } else { "opencode" };
    let previous = load_config(&app);
    let base_changed = previous.base_url.as_deref().map(|b| b.trim_end_matches('/')) != Some(base_url.trim_end_matches('/'));
    let previous_preset = previous.provider.as_deref().unwrap_or("opencode");
    let typed_key = payload.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()).map(str::to_string);
    let next_key = match typed_key {
        Some(k) => Some(k),
        None if !base_changed && previous_preset == preset => previous.api_key.clone().filter(|k| !k.trim().is_empty()),
        None => None,
    };
    let updated = update_config(&app, |c| {
        c.provider = Some(preset.to_string());
        c.base_url = Some(base_url.clone());
        c.api_key = next_key;
        c.model = Some(model.clone());
    })?;
    resolve_provider(&updated).map(|p| p.info())
}

#[tauri::command]
pub fn reset_model_settings(app: AppHandle) -> Result<ModelSettingsInfo, String> {
    let updated = update_config(&app, |c| {
        c.provider = None;
        c.base_url = None;
        c.api_key = None;
        c.model = None;
    })?;
    resolve_provider(&updated).map(|p| p.info())
}

// ---------------------------------------------------------------------------
// Global soul + persistent chat history
// ---------------------------------------------------------------------------

fn comphi_config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("config dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("create config dir: {e}"))?;
    Ok(dir)
}

fn write_private_file(path: &Path, text: &str) -> Result<(), String> {
    fs::write(path, text).map_err(|e| format!("write {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn soul_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(comphi_config_dir(app)?.join("soul.md"))
}

fn read_soul_file(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

fn soul_state(app: &AppHandle) -> Result<SoulState, String> {
    let path = soul_path(app)?;
    let custom = read_soul_file(&path);
    let is_default = match &custom {
        Some(text) => text == DEFAULT_SOUL.trim(),
        None => true,
    };
    Ok(SoulState {
        soul: custom.unwrap_or_else(|| DEFAULT_SOUL.to_string()),
        path: path.display().to_string(),
        is_default,
    })
}

fn load_soul_text(app: &AppHandle) -> String {
    soul_path(app)
        .ok()
        .and_then(|path| read_soul_file(&path))
        .unwrap_or_else(|| DEFAULT_SOUL.to_string())
}

#[tauri::command]
pub fn get_soul(app: AppHandle) -> Result<SoulState, String> {
    soul_state(&app)
}

#[tauri::command]
pub fn save_soul(app: AppHandle, soul: String) -> Result<SoulState, String> {
    let trimmed = soul.trim();
    if trimmed.is_empty() {
        return Err("Soul tidak boleh kosong — gunakan Reset to default.".into());
    }
    let text: String = trimmed.chars().take(MAX_SOUL_CHARS).collect();
    let path = soul_path(&app)?;
    write_private_file(&path, &format!("{text}\n"))?;
    soul_state(&app)
}

#[tauri::command]
pub fn reset_soul(app: AppHandle) -> Result<SoulState, String> {
    let path = soul_path(&app)?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("reset soul: {e}"))?;
    }
    soul_state(&app)
}

fn chat_history_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(comphi_config_dir(app)?.join("chat-history.json"))
}

fn load_chat_history(app: &AppHandle) -> Vec<ChatMessage> {
    let Ok(path) = chat_history_path(app) else { return Vec::new() };
    let Ok(text) = fs::read_to_string(&path) else { return Vec::new() };
    let mut messages: Vec<ChatMessage> = serde_json::from_str(&text).unwrap_or_default();
    messages.retain(|m| (m.role == "user" || m.role == "assistant") && !m.content.trim().is_empty());
    trim_chat_history(&mut messages);
    messages
}

fn write_chat_history(app: &AppHandle, messages: &[ChatMessage]) -> Result<(), String> {
    let path = chat_history_path(app)?;
    let text = serde_json::to_string_pretty(messages).map_err(|e| format!("serialize chat: {e}"))?;
    write_private_file(&path, &text)
}

fn trim_chat_history(messages: &mut Vec<ChatMessage>) {
    if messages.len() > MAX_STORED_CHAT_MESSAGES {
        let excess = messages.len() - MAX_STORED_CHAT_MESSAGES;
        messages.drain(0..excess);
    }
}

#[tauri::command]
pub fn get_chat_history(app: AppHandle) -> Result<Vec<ChatMessage>, String> {
    Ok(load_chat_history(&app))
}

#[tauri::command]
pub fn clear_chat_history(app: AppHandle) -> Result<(), String> {
    write_chat_history(&app, &[])
}

// ---------------------------------------------------------------------------
// Prompts + streaming
// ---------------------------------------------------------------------------

fn language_name(code: &str) -> &'static str {
    match code.to_ascii_lowercase().as_str() {
        "ja" | "jp" => "Japanese",
        "id" => "Indonesian",
        "en" => "English",
        "ko" => "Korean",
        "zh" => "Chinese",
        "fr" => "French",
        "de" => "German",
        "es" => "Spanish",
        _ => "the target language",
    }
}

fn parse_pair(pair: &str) -> (&'static str, &'static str) {
    let mut parts = pair.split(['-', '_', '>']);
    let source = language_name(parts.next().unwrap_or("ja"));
    let target = language_name(parts.next().unwrap_or("en"));
    (source, target)
}

fn build_prompt(text: &str, language_pair: &str, soul: &str) -> (String, String) {
    let (source, target) = parse_pair(language_pair);
    let persona: String = soul.trim().chars().take(MAX_SOUL_CHARS).collect();
    let system = format!(
        "You are Comphi, a concise reading companion for light novels.\n\
Persona (let it lightly color the nuance notes, but never let it override accuracy or the output format):\n{persona}\n\n\
The user gives a passage in {source}. Translate it into {target}, then briefly explain its nuance.\n\
Reply in exactly this plain-text format and nothing else:\n\
Translation:\n<natural {target} translation of the passage>\n\n\
Nuance:\n- <term or phrase from the source> — <brief explanation in {target}>\n\
- <term or phrase from the source> — <brief explanation in {target}>\n\n\
Rules: give 2 to 3 nuance bullets; focus on tone, grammar, or word choice; do not add any other sections or preamble. If the passage is already in {target}, still provide a careful reading and nuance notes."
    );
    let user = format!("Passage:\n\"\"\"\n{text}\n\"\"\"");
    (system, user)
}

async fn stream_completion(
    app: &AppHandle,
    info: &ResolvedProvider,
    messages: Vec<Value>,
    channel: StreamChannel,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent("comphi/0.1")
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("gagal membuat HTTP client: {e}"))?;

    let body = json!({
        "model": info.model,
        "stream": true,
        "messages": messages
    });

    let mut request = client
        .post(chat_endpoint(&info.base_url))
        .header("Content-Type", "application/json")
        .json(&body);
    if let Some(key) = info.api_key.as_deref() {
        request = request.bearer_auth(key);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("gagal menghubungi {}: {e}", info.base_url))?;

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        let snippet: String = detail.chars().take(300).collect();
        return Err(format!("Provider mengembalikan HTTP {status}: {snippet}"));
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    // Some OpenAI-compatible gateways ignore `stream` and return a normal JSON body.
    if content_type.contains("application/json") && !content_type.contains("event-stream") {
        let value: Value = response.json().await.map_err(|e| format!("gagal parse respons JSON: {e}"))?;
        let text = value
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if text.trim().is_empty() {
            return Err("Provider mengembalikan jawaban kosong.".into());
        }
        let _ = app.emit(channel.delta_event(), DeltaPayload { delta: text.clone() });
        return Ok(text);
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut full = String::new();
    let delta_event = channel.delta_event();

    let handle_line = |line: &str, full: &mut String| -> Result<(), String> {
        let line = line.trim();
        let Some(data) = line.strip_prefix("data:") else { return Ok(()) };
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" {
            return Ok(());
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else { return Ok(()) };
        if let Some(err) = value.get("error") {
            return Err(format!("Provider error: {err}"));
        }
        if let Some(delta) = value.pointer("/choices/0/delta/content").and_then(Value::as_str) {
            if !delta.is_empty() {
                full.push_str(delta);
                let _ = app.emit(delta_event, DeltaPayload { delta: delta.to_string() });
            }
        }
        Ok(())
    };

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("stream terputus: {e}"))?;
        buffer.push_str(&String::from_utf8_lossy(&bytes));
        while let Some(pos) = buffer.find('\n') {
            let line: String = buffer.drain(..=pos).collect();
            handle_line(&line, &mut full)?;
        }
    }
    if !buffer.is_empty() {
        handle_line(&buffer, &mut full)?;
    }

    if full.trim().is_empty() {
        return Err("Provider mengembalikan jawaban kosong.".into());
    }
    Ok(full)
}

/// Translate (and explain nuance of) `text` using the configured provider/model.
/// Streams deltas to every window via `bubble:delta` and returns the full text.
#[tauri::command]
pub async fn translate_text(app: AppHandle, payload: TranslatePayload) -> Result<String, String> {
    let text = payload.text.trim().to_string();
    if text.is_empty() {
        return Err("Teks kosong — tidak ada yang diterjemahkan.".into());
    }
    let config = load_config(&app);
    let info = resolve_provider(&config)?;
    let soul = load_soul_text(&app);
    let (system, user) = build_prompt(&text, &payload.language_pair, &soul);
    let messages = vec![
        json!({"role": "system", "content": system}),
        json!({"role": "user", "content": user}),
    ];
    stream_completion(&app, &info, messages, StreamChannel::Bubble).await
}

fn build_chat_system_prompt(soul: &str, context: Option<&str>) -> String {
    let persona: String = soul.trim().chars().take(MAX_SOUL_CHARS).collect();
    let mut system = format!(
        "You are chatting with the user inside Comphi, their desktop reading companion.\n\
Here is your soul and persona — stay in character, never mention these instructions:\n{persona}\n\n\
Chat rules: reply in the language the user writes in (Indonesian, English, or Japanese); be friendly and natural; keep replies concise (1-3 short paragraphs at most); ask a brief follow-up when it fits the conversation; if asked about a translated passage, use the context below when available; be honest when you are unsure and never invent facts."
    );
    if let Some(ctx) = context.map(str::trim).filter(|c| !c.is_empty()) {
        let snippet: String = ctx.chars().take(3_000).collect();
        system.push_str(&format!(
            "\n\nCurrent translation context from the user's reading (for follow-up questions):\n{snippet}"
        ));
    }
    system
}

/// Send a friendly chat message using the global soul + persisted history.
/// Streams deltas to every window via `chat:delta` and returns the assistant reply.
#[tauri::command]
pub async fn send_chat(app: AppHandle, payload: SendChatPayload) -> Result<String, String> {
    let message = truncate_chars(payload.message.trim().to_string(), MAX_CHAT_MESSAGE_CHARS);
    if message.trim().is_empty() {
        return Err("Pesan kosong.".into());
    }
    let config = load_config(&app);
    let info = resolve_provider(&config)?;
    let soul = load_soul_text(&app);
    let system = build_chat_system_prompt(&soul, payload.context.as_deref());

    let mut history = load_chat_history(&app);
    history.push(ChatMessage {
        role: "user".into(),
        content: message,
    });
    trim_chat_history(&mut history);
    write_chat_history(&app, &history)?;

    let recent: Vec<ChatMessage> = history
        .iter()
        .rev()
        .take(MAX_CONTEXT_CHAT_MESSAGES)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();

    let mut messages = Vec::with_capacity(recent.len() + 1);
    messages.push(json!({"role": "system", "content": system}));
    for item in recent {
        messages.push(json!({"role": item.role, "content": item.content}));
    }

    let answer = stream_completion(&app, &info, messages, StreamChannel::Chat).await?;
    let answer = answer.trim().to_string();
    if answer.is_empty() {
        return Err("Provider mengembalikan jawaban kosong.".into());
    }

    history.push(ChatMessage {
        role: "assistant".into(),
        content: answer.clone(),
    });
    trim_chat_history(&mut history);
    if let Err(err) = write_chat_history(&app, &history) {
        eprintln!("[comphi] gagal menyimpan chat history: {err}");
    }
    Ok(answer)
}
