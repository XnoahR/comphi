use std::process::Command;

/// Read the currently selected text (X11 PRIMARY selection) or fall back to the clipboard.
/// Requires `xclip` or `xsel` on Linux X11.
#[tauri::command]
pub fn read_selection() -> Result<Option<String>, String> {
    let candidates: [(&str, &[&str]); 4] = [
        ("xclip", &["-o", "-selection", "primary"]),
        ("xsel", &["--primary", "--output"]),
        ("xclip", &["-o", "-selection", "clipboard"]),
        ("xsel", &["--clipboard", "--output"]),
    ];
    let mut missing = false;
    for (cmd, args) in candidates {
        match Command::new(cmd).args(args).output() {
            Ok(output) if output.status.success() => {
                let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !text.is_empty() {
                    return Ok(Some(truncate_chars(text, 12_000)));
                }
            }
            Ok(_) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                missing = true;
            }
            Err(_) => {}
        }
    }
    if missing {
        Err("xclip atau xsel tidak ditemukan — install salah satunya untuk capture teks.".into())
    } else {
        Ok(None)
    }
}

pub fn truncate_chars(text: String, max: usize) -> String {
    if text.chars().count() <= max {
        return text;
    }
    text.chars().take(max).collect::<String>() + "\n… (dipotong)"
}
