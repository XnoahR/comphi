mod characters;
mod config;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            config::get_config,
            config::save_config,
            characters::list_custom_characters,
            characters::load_custom_character
        ])
        .run(tauri::generate_context!())
        .expect("error while running comphi");
}
