#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // WebKitGTK on Pop!_OS (hybrid Intel/NVIDIA) renders a blank WebGL canvas with the
    // DMA-BUF renderer - the Live2D model is loaded but nothing is drawn. Disabling it
    // makes WebGL (and the transparent window) work. Respect an explicit user override.
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
    comphi_lib::run();
}
