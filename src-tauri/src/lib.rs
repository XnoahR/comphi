mod capture;
mod characters;
mod config;
mod llm;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            config::get_config,
            config::save_config,
            config::patch_config,
            characters::list_custom_characters,
            characters::load_custom_character,
            capture::read_selection,
            llm::translate_text,
            llm::get_model_settings,
            llm::get_opencode_model_settings,
            llm::fetch_models,
            llm::save_model_settings,
            llm::reset_model_settings,
            llm::get_soul,
            llm::save_soul,
            llm::reset_soul,
            llm::get_chat_history,
            llm::clear_chat_history,
            llm::send_chat
        ])
        .run(tauri::generate_context!())
        .expect("error while running comphi");
}
