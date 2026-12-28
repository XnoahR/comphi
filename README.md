# Comphi

Desktop companion untuk baca light novel: karakter Live2D yang jalan-jalan di desktop, lalu (rencana Tahap 2+) bantu terjemahan dan jelasin nuansa teks lewat bubble / chatbox.

Status: **Tahap 1** — desktop pet dengan karakter Live2D custom (default: maskot Ayumu kalau terpasang, fallback Zundamon), state machine, auto-wander, drag, klik reaksi, dan konfigurasi model/provider belum masuk (Tahap 2–3).

## Stack

- **Tauri v2** (Rust core + WebKitGTK/WebView)
- **Vite + TypeScript** (vanilla)
- **PixiJS 8** + `@jannchie/pixi-live2d-display` (Cubism 4) + `live2dcubismcore.min.js`

## Menjalankan (dev)

Prasyarat Linux (Ubuntu/Pop!_OS 24.04):

```bash
sudo apt update && sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev build-essential
# Rust stable terbaru (butuh rustc >= 1.97 untuk dependensi Tauri saat ini)
rustup update stable
bun install --backend=copyfile
bun run tauri dev
```

Build binary (tanpa bundler):

```bash
bun run tauri build --debug --no-bundle
# hasil: src-tauri/target/debug/comphi
```

## Karakter custom

Taruh folder Live2D Cubism 4 di:

```
~/.local/share/com.raychi.comphi/characters/<id>/
```

Minimal berisi `*.model3.json`, `.moc3`, texture, expressions/motions. Tambahkan `character.json` (opsional) untuk nama, tuning, mapping state, dan reaksi — lihat `README.md` yang dibuat otomatis di folder `characters/`.

Karakter default: `selected_character` di `~/.config/com.raychi.comphi/config.json`; kalau kosong → folder `ayumu` kalau ada → fallback `zundamon`.

## Workaround WebKitGTK (Linux)

- `WEBKIT_DISABLE_DMABUF_RENDERER=1` di-set otomatis dari `src-tauri/src/main.rs` (tanpa ini WebGL tidak menggambar).
- Clear-color cache Pixi di-reset di `prerender` (transparansi).
- Texture di-decode lewat `Image` + URL model relatif untuk build produksi custom protocol `tauri://`.
- `outerPosition()` vs `setPosition()` X11 dikalibrasi di `PetController.setOuterPosition`.

## Kredit & lisensi aset

- **Zundamon** (Live2D sample model): ilustrasi 坂本アヒル · modeling Live2D Inc. — tunduk pada Live2D Free Material License / sample data terms dan ketentuan Tohoku Zunko Project; lihat `public/models/zundamon/ReadMe.txt`. Individu/usaha kecil boleh komersial; usaha menengah/besar hanya private testing.
- Kode proyek: belum ditentukan lisensinya.
