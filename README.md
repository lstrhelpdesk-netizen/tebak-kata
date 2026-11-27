# Tebak Kata Multiplayer

Game tebak kata untuk acara kantor. Satu laptop Game Master (GM) menjalankan server,
peserta (sampai 70-an orang) bermain dari browser laptop masing-masing.

## Menjalankan (di laptop GM)
1. Pasang **Node.js** (versi 16 ke atas) dari https://nodejs.org — sekali saja.
2. Ekstrak folder ini, lalu:
   - **Windows:** klik dua kali `jalankan.bat`
   - **Mac/Linux:** klik dua kali `jalankan.command`, atau di terminal: `node server.js`
3. Jendela server menampilkan alamat untuk peserta, misalnya `http://192.168.1.25:3000`.
   Halaman GM terbuka otomatis di `http://localhost:3000/gm`; PIN GM tertera di jendela server (atur sendiri: `GM_PIN=1234 node server.js`).
4. Jika Windows menampilkan peringatan firewall, pilih **Allow access** (jaringan privat).

Tidak perlu `npm install`. Tidak perlu internet, cukup satu jaringan Wi-Fi/LAN yang sama.

## Alur permainan (multi-kategori, skor akumulasi)
**Peserta:** buka alamat dari GM → isi nama → "Masuk Room". Nama tidak boleh sama dengan peserta lain
(huruf besar/kecil dan spasi di ujung tidak dibedakan). Kalau halaman ter-refresh atau Wi-Fi putus,
buka lagi alamat yang sama dan masuk dengan nama yang sama untuk lanjut (skor tetap aman).
Peserta baru tidak bisa masuk setelah ronde pertama dimulai.

**GM, untuk setiap ronde:**
1. Atur **jumlah kategori** (default 3, tombol − / +), lalu pilih **kategori** (manual atau 🎲 Acak). Kategori yang sudah dimainkan terkunci.
2. Pastikan semua peserta sudah masuk, lalu **Mulai Ronde**. Layar peserta menampilkan hitung mundur 3-2-1.
3. Selama ronde, **Live Point Board** menampilkan skor per kategori, skor ronde berjalan, dan **total**
   (urutkan berdasarkan "Total skor" atau "Ronde ini"). Pilih "10 besar" atau "Semua" untuk 70 peserta.
4. Ronde selesai otomatis saat semua peserta selesai (atau tekan **Akhiri Game Sekarang**).
   Muncul **Hasil Ronde**: podium ronde ini + klasemen total per kategori.
5. Tekan **Lanjut ke Ronde Berikutnya**, pilih kategori baru. Skor terakumulasi.
6. Setelah kategori terakhir, tekan **Lihat Juara Keseluruhan** untuk podium dan klasemen akhir
   (total + rincian per kategori). **Unduh Hasil (CSV)** tersedia untuk Excel.
7. **Seri Baru** mengosongkan semua skor dengan peserta tetap di room.

Peserta melihat peringkat ronde, total skor, peringkat total, dan rincian per kategori di layarnya masing-masing.

## Kategori tersedia
KOTA DI INDONESIA, NAMA HEWAN, NAMA BUAH, NAMA NEGARA, MAKANAN DAN MINUMAN, DUNIA KANTOR, TEKNOLOGI, PROFESI,
OLAHRAGA, BUAH DAN SAYUR, IBU KOTA NEGARA, ISTILAH PERBANKAN.
GM bisa memilih kategori sendiri atau menekan **🎲 Acak Kategori** (dipilih acak dari kategori yang belum dimainkan).
Tambah kategori sendiri (misalnya nama divisi, produk, atau istilah internal perusahaan) dengan mengedit `kata.json`:
satu kategori = satu daftar kata HURUF BESAR (disarankan minimal 40-50 kata), lalu jalankan ulang server.

## Aturan poin (sama dengan prototype)
- Waktu awal 60 detik per peserta.
- Jawaban benar +1 poin; kata lebih dari 10 karakter (termasuk spasi) +3 poin.
- Beruntun 3x benar: +5 poin dan +5 detik.
- Beruntun 6x benar: Mode Api — poin dasar +2 untuk jawaban berikutnya dan +1 detik tiap jawaban benar.
- Jawaban salah atau Lewati mereset beruntun dan Mode Api.
- Skor sama diurutkan berdasarkan jumlah jawaban benar; jika masih sama, peringkatnya sama.
- Peringkat total = jumlah skor semua kategori (tie-break: total jawaban benar).

## Catatan
- Setiap peserta mendapat **urutan kata dan susunan huruf acak yang berbeda**, sehingga tidak bisa saling menyontek. Posisi kata bonus (lebih dari 10 huruf) dibuat sama untuk semua peserta agar peluang poinnya setara. Kunci jawaban dan timer ada di server, jadi tidak bisa dicurangi lewat browser.
- Halaman `/gm` dilindungi **PIN Game Master**. Atur sendiri dengan variabel `GM_PIN`; jika tidak diatur, PIN acak ditampilkan di jendela server.
- Peserta tidak bisa masuk setelah ronde pertama dimulai (room terkunci sampai Seri Baru).
- Mengubah daftar kata: edit `kata.json` (satu kategori = satu daftar kata, HURUF BESAR), lalu jalankan ulang server.
- Mengganti port: `PORT=4000 node server.js` (Windows: `set PORT=4000 && node server.js`).
  Mengganti durasi: `GAME_TIME=90 node server.js`.

## Jika peserta tidak bisa membuka alamat
- Pastikan semua di Wi-Fi/jaringan yang sama dengan laptop GM.
- Beberapa Wi-Fi kantor memblokir komunikasi antar-laptop ("client isolation"). Minta IT mematikannya
  untuk acara ini, atau gunakan hotspot HP / router sendiri.
- Izinkan Node.js di firewall laptop GM (port 3000).

---

# Opsi B: Deploy ke server cloud gratis (Render)

Dipakai kalau laptop peserta tidak bisa menjangkau laptop GM (beda segmen jaringan/VLAN).
Semua orang cukup membuka satu alamat `https://...onrender.com` lewat internet.

1. **GitHub:** buat akun di github.com, lalu repository baru (boleh Private). Klik *Add file → Upload files*,
   seret SEMUA isi folder ini (termasuk folder `public`), lalu *Commit changes*.
2. **Render:** daftar di render.com dengan akun GitHub tadi (tanpa kartu kredit).
3. Klik **New + → Web Service**, pilih repository tadi, lalu isi:
   - Runtime: **Node**
   - Build Command: `echo ok`
   - Start Command: `node server.js`
   - Instance Type: **Free**
4. Di bagian **Environment Variables**, tambah `GM_PIN` dengan nilai PIN pilihanmu (contoh: `kantor2026`).
5. Klik **Create Web Service**. Setelah selesai, Render memberi alamat seperti `https://tebak-kata-abcd.onrender.com`.
6. **Peserta** membuka alamat itu. **GM** membuka alamat yang sama + `/gm`, lalu memasukkan PIN.

## Catatan penting untuk server gratis
- Server gratis **tertidur setelah 15 menit tanpa aktivitas** dan butuh sekitar 1 menit untuk bangun.
  Buka alamat game dan halaman GM **10-15 menit sebelum acara** supaya server sudah aktif.
  Selama halaman GM atau peserta terbuka, aplikasi mengirim sinyal keep-alive otomatis.
- Data game disimpan di memori. Jika Render me-restart server (bisa terjadi sewaktu-waktu), peserta
  diminta masuk ulang dan game diulang dari lobby.
- Lakukan **uji coba dengan beberapa laptop** sebelum acara. Server gratis punya CPU kecil dan
  belum diuji dengan 70 pengguna sungguhan di Render.
- Pastikan jaringan kantor tidak memblokir domain `onrender.com`.
