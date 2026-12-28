# Comphi — Rencana & Arsitektur

Status: Tahap 0 (spike karakter) dimulai 2026-12-28.
Mockup UI: [`mockup.html`](./mockup.html).

## 1. Ringkasan

Comphi adalah desktop companion untuk baca light novel: karakter chibi yang jalan-jalan di layar, lalu membantu menerjemahkan dan menjelaskan nuansa teks yang sedang dibaca (mode select + hotkey atau screenshot OCR), dengan tampilan bubble ringkas dan chatbox.

Fokus Tahap 0–1: karakter dulu (Live2D Zundamon sebagai placeholder sampai aset maskot Ayumu siap). Pipeline baca/LLM menyusul di Tahap 2–3.

## 2. Stack

- **Tauri v2** — inti Rust + frontend webview sistem (WebKitGTK di Linux). Alasan: Live2D runtime berbasis WebGL/JS sehingga wajib webview; Tauri jauh lebih ringan dari Electron.
- **Frontend**: Vite + TypeScript (vanilla, tanpa framework berat). Render Live2D via PixiJS + `@jannchie/pixi-live2d-display` (Pixi v8) dan `live2dcubismcore.min.js`.
- **Backend Rust**: window transparan/always-on-top, tray, global shortcut, screenshot/OCR, config + API key, streaming LLM.
- **Model**: `zundamon_ja/runtime` (Live2D Cubism 4 sample resmi, lisensi individu/usaha kecil — lihat `ReadMe.txt`) sebagai placeholder. Adapter karakter dibuat agar bisa diganti sprite/SVG maskot Ayumu tanpa menyentuh modul capture/chat.
- **Ditunda**: TTS/VOICEVOX (nanti lewat PhiCorvi), export Anki/Yomitan, multi-monitor.

## 3. Hierarki aplikasi

```
comphi/
├─ docs/                 mockup.html · RENCANA.md · PRD.md
├─ public/models/        zundamon/ (runtime Live2D + lisensi) · vendor/live2dcubismcore.min.js
├─ zundamon_ja/          sumber asli (cmo3/can3/runtime) — tidak diubah
├─ src-tauri/            Rust core (Tauri v2)
│  ├─ src/               main.rs · lib.rs (nanti: windows/ · commands/ · services/)
│  └─ tauri.conf.json
├─ src/                  frontend TS
│  ├─ main.ts            bootstrap window pet
│  ├─ style.css          token & layout
│  └─ character/         (nanti) adapter Live2D / Sprite, state machine
│  └─ panel/             (nanti) Bubble · Chat · ModelPicker · Settings · CaptureOverlay
├─ index.html
└─ test/                 tes render browser (opsional)
```

Rencana jendela Tauri:
- `pet` — transparan, undecorated, always-on-top, skip taskbar; canvas Live2D; wandering/drag.
- `panel` — bubble/chat/model picker/settings, menempel ke posisi pet.
- `capture` — overlay layar penuh sementara untuk memilih area OCR.

Komunikasi: Tauri commands/events (`character-state`, `text-captured`, `stream-token`, `set-view`). Modul karakter tidak tahu soal LLM; modul chat tidak tahu cara render Live2D.

## 4. Roadmap

| Tahap | Fokus | Deliverable | Status |
|---|---|---|---|
| 0 | Spike karakter: skeleton Tauri v2, jendela transparan always-on-top, render Zundamon `moc3` di webview, panel tes 32 expression + 23 motion, tes WebGL/transparansi/perf di Pop!_OS | Zundamon tampil di desktop + motion/expression bisa dipicu | selesai (2026-12-28; klik/drag GUI perlu konfirmasi manual owner) |
| 1 | Karakter hidup: registry karakter custom (folder `characters/` + manifest, default `ayumu` fallback `zundamon`), state machine (`idle/walk/think/talk/listen/sleep`) dengan mapping manifest, wander di layar, drag window, klik reaksi, posisi & karakter tersimpan, panel dev hidden by default | Desktop pet hidup + karakter bisa diganti | selesai (2026-12-28; perlu uji manual tombol klik/switch di UI) |
| 2 | Core companion: global hotkey select → clipboard → bubble LLM; OCR region capture; prompt translation EN + nuance JP–EN; streaming | Bubble mode nyata | belum |
| 3 | Chatbox + provider/model custom (OpenAI-compatible, key lokal), riwayat percakapan | Chat mode nyata | belum |
| 4 | Polish & rilis: settings, tray, AppImage/deb, credit/lisensi, cek RAM/CPU, README | MVP rilis | belum |

### Acceptance Tahap 0

- `bun run tauri dev` membuka jendela transparan, always-on-top, tanpa frame, yang merender Zundamon.
- Model berhasil dimuat dari `public/models/zundamon/zundamon.model3.json` (moc3 + texture 4096 + physics).
- Tombol/selector di layar bisa memutar minimal beberapa motion (`wave`, `think`, `laugh`, dll.) dan expression (`exp_smile`, `exp_shy`, `exp_surprise`, dll.).
- Klik pada model memicu reaksi (motion/expression) dan drag menggeser jendela.
- Catatan performa (RAM/CPU awal) dan hasil tes transparansi/WebGL di WebKitGTK dicatat di laporan.
- Catatan risiko: WebKitGTK kadang butuh `WEBKIT_DISABLE_DMABUF_RENDERER=1` atau sejenis untuk transparansi/WebGL; dicatat tergantung hasil.

### Hasil verifikasi Tahap 0 (2026-12-28)

- `bun run tauri build --debug --no-bundle` sukses setelah `rustup update stable` (rustc 1.101.0) dan install `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`, `libxdo-dev`.
- Jendela `Comphi` 760×697 (GTK menambah 37px tinggi), transparan, tanpa dekorasi, always-on-top, render Zundamon `moc3` + 23 motion + 32 expression; ~40 FPS (build debug) di WebKitGTK WebGL2.
- Workaround yang diperlukan di Linux/WebKitGTK:
  - `WEBKIT_DISABLE_DMABUF_RENDERER=1` di-set dari `main.rs` (tanpa ini model termuat tapi kanvas WebGL kosong).
  - Clear-color cache Pixi di-reset di `prerender` (tanpa ini canvas clear `1,1,1,0` → latar putih, bukan transparan).
  - `Assets.setPreferences({ preferCreateImageBitmap: false, preferWorkers: false })` + URL model relatif (`models/...`, tanpa leading slash) — tanpa ini texture gagal di build produksi (`tauri://` custom protocol + `path.toAbsolute` Pixi).
- Catatan performa awal (debug build, DMABUF off): `comphi` ~182 MB RSS, `WebKitWebProcess` ~355 MB RSS, ~1 core CPU saat animasi terus-menerus. Perlu optimasi di Tahap 1 (release build, downscale texture, idle throttling, coba PRIME/NVIDIA).
- Belum diverifikasi dengan mouse nyata: klik model (reaksi random) dan drag jendela (`startDragging`, capability `core:window:allow-start-dragging` sudah ditambahkan).

### Hasil Tahap 1 (2026-12-28)

- Registry karakter: builtin `zundamon` (embedded) + custom dari `~/.local/share/com.raychi.comphi/characters/<id>/`; folder berisi `*.model3.json` + runtime, opsional `character.json` (lihat `README.md` yang dibuat otomatis di folder `characters/`).
- Custom character dimuat lewat Rust command `load_custom_character` (file di-base64 → blob URL; `model3.json` di-rewrite agar menunjuk blob URL; motion `Name` diisi dari nama file asli supaya label tetap `wave`/`face:talk`, bukan UUID blob).
- Default karakter: `config.selected_character` → kalau tidak ada, `ayumu` bila terpasang → `zundamon` → pertama yang ada. Config disimpan di `~/.config/com.raychi.comphi/config.json` (`selected_character`, `window_x`, `window_y`).
- Perilaku: state machine `idle/walk/think/talk/listen/sleep` (mapping via `character.json` `states`, fallback heuristik untuk karakter tanpa manifest); auto-wander (4.5–9 dtk idle → jalan 75 px/s di area kerja monitor, hadap kiri/kanan), drag window, klik model = reaksi dari `reactions` (fallback random motion+expression), simpan posisi; panel dev hidden default, tombol gear membuka panel.
- Workaround X11/GTK: `outerPosition()` vs `setPosition()` beda offset ±37px (frame tak terlihat) → dikalibrasi sekali di `PetController.setOuterPosition`, jadi wander tidak lagi bikin window naik tiap siklus. Jangan kirim `outerPosition()` langsung ke `setPosition()`.
- Verifikasi: build debug Tauri jalan; folder custom `ayumu` berisi runtime Zundamon + `character.json` ("Ayumu Test") terpilih otomatis & ter-render; fallback ke `zundamon` saat folder dihapus; wander horizontal dan drag window diverifikasi dengan `xdotool`; panel & picker menampilkan 2 karakter + label motion benar.
- Belum diverifikasi manual: klik mouse pada model (reaksi) dan ganti karakter lewat dropdown di UI app Tauri (kode sama dengan load awal); panel dev scroll di window kecil. Folder tes `ayumu` sudah dihapus lagi.
- Performa debug build masih ~180 MB (comphi) + ~350 MB (WebKitWebProcess); optimasi (release build, texture downscale, idle throttle) belum dikerjakan (Tahap 1c).

## 5. Keputusan

- **Q-1** Stack: Tauri v2 (Rust + webview), bukan Electron/Python Qt. Disetujui owner 2026-12-28.
- **Q-2** Nama project: **Comphi** (folder `Programming/Open Source/comphi`, dipindah dari `Experiment/comphi` 2026-12-28). Disetujui owner 2026-12-28.
- **Q-3** Karakter: target utama maskot **Ayumu**; selama aset belum ada, Zundamon Live2D dipakai sebagai placeholder. Renderer karakter dibuat adapter-based agar penggantian nanti murah.
- **Q-4** TTS: ditunda, jalur integrasi lewat **PhiCorvi** (VOICEVOX/Fish Audio).
- **Q-5** Output penjelasan Jepang: JP–EN bilingual; UI chrome Indonesia.
