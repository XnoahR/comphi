# Comphi — PRD Singkat

Status: Usulan / hidup — Tahap 0 dimulai 2026-12-28.

## 1. Tujuan

Comphi menemani baca light novel dalam bahasa Jepang tanpa pindah tab: pengguna memilih teks (atau memotret area layar), lalu karakter chibi memberi terjemahan ringkas + penjelasan nuansa; bisa dilanjutkan tanya-jawab di chatbox.

## 2. Pengguna & konteks

- Pengguna: pemilik (single-user, Linux Pop!_OS X11), baca LN di Yatsu Reader (browser), kadang app lain.
- Tidak menggantikan Yatsu Reader; Comphi overlay lintas aplikasi.
- Bahasa penjelasan Jepang: English + Japanese (bilingual), UI Indonesia.

## 3. Kebutuhan fungsional

- **F-1 Karakter** — chibi desktop overlay transparan, always-on-top, muncul di layar, bisa berjalan-jalan (wander), di-drag, diklik untuk reaksi, dengan ekspresi/motion yang mengikuti status aplikasi (idle, membaca, berpikir, bicara).
- **F-2 Mode ambil teks** — dua mode yang bisa diganti: (a) select teks + global hotkey → clipboard; (b) screenshot area layar → OCR (model vision, fallback Tesseract).
- **F-3 Bubble mode** — setelah teks masuk, bubble ringkas muncul di dekat karakter: kutipan Jepang, terjemahan EN singkat, 2 poin nuansa JP–EN, tombol buka chat/copy, chip model.
- **F-4 Chat mode** — chatbox yang bisa dibuka/minimize dari bubble; percakapan lanjutan tentang nuansa/kosakata/konteks halaman; input teks.
- **F-5 Model/provider** — pilih provider & model seperti OpenCode; konfigurasi provider custom OpenAI-compatible (nama, base URL, API key, model); key disimpan lokal di luar repo.
- **F-6 Konfigurasi** — mode capture, perilaku bubble/chat, hotkey, posisi karakter tersimpan.
- **F-7 Karakter adapter** — renderer bisa Live2D (Zundamon) atau sprite (maskot Ayumu saat aset siap) tanpa mengubah modul capture/chat.

## 4. Non-goals untuk MVP

- TTS/audio (ditunda; nanti via PhiCorvi/VOICEVOX).
- Export Anki/Yomitan, akun/multi-user, Windows/macOS, mobile.
- Mengubah atau menyalin aset berlisensi proprietary (Steam dsb.).

## 5. Roadmap & acceptance

Lihat [`RENCANA.md`](./RENCANA.md). Tahap 0 fokus karakter: jendela Tauri transparan + Zundamon Live2D + pemicu motion/expression + tes performa/transparansi.
