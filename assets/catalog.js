// [name, price in IDR, fixed price: invoiced as soon as it is ordered (otherwise "from", after a written quote)]
export const services = {
 aplikasi:['Aplikasi web',8000000], otomasi:['Otomasi bisnis',2000000], agen:['WhatsApp AI Agent',1500000],
 landing:['Landing page',1500000,true], website:['Website company profile',3500000],
 android:['Aplikasi Android + Google Play',12000000], playstore:['Publikasi aplikasi ke Google Play',750000,true],
 konsultasi:['Konsultasi setup Aurora',150000,true], coexistence:['Pendampingan WhatsApp Coexistence',350000,true],
 lokakarya:['Penyusunan FAQ WA AI Agent',500000,true],operator:['Pelatihan operator Aurora',250000,true]
};
// What a fixed-price order includes; printed on its invoice.
export const fixedScope = {
 landing:'Satu halaman landing page responsif (hingga 6 bagian), tombol WhatsApp atau formulir, SEO dasar dan pemasangan di domain Anda. Selesai 7 hari kerja setelah materi lengkap, termasuk 2 kali revisi. Domain dan hosting tidak termasuk. Jika Aurora tidak menyerahkan hasilnya, dana dikembalikan penuh.',
 lokakarya:'Sesi daring 120 menit melalui Google Meet untuk menyusun 10 pasangan tanya-jawab dari informasi bisnis Anda dan aturan kapan chat diserahkan ke operator. Dokumen hasilnya dikirim lewat email dalam 1 hari kerja setelah sesi dan siap dipakai untuk paket WhatsApp AI Agent. Jadwal dikonfirmasi dalam satu hari kerja setelah pembayaran. Pembatalan sebelum sesi: dana dikembalikan penuh.',
 playstore:'Publikasi satu aplikasi Android yang sudah jadi ke Google Play melalui akun Play Console Anda: listing toko, ikon dan screenshot, Data safety, rating konten, pengujian tertutup dan pengajuan review. Biaya akun Play Console (US$25) tidak termasuk. Keputusan review ada pada Google; jika Aurora tidak mengajukan aplikasi, dana dikembalikan penuh.'
};
export const plans = {
 starter:['WA AI Agent Starter','Jawaban pertanyaan umum untuk satu nomor bisnis.'],
 growth:['WA AI Agent Business','Penerusan percakapan ke tim layanan pelanggan.'],
 pro:['WA AI Agent Pro','Hubungkan percakapan dengan sistem internal.'],
 social:['Social Media AI Agent','Susun draf balasan untuk ditinjau operator.'],
 crm:['Aurora CRM','Pantau calon pelanggan dan jadwal tindak lanjut.'],
 hr:['Aurora HRIS','Kelola pengajuan cuti dan administrasi tim.'],
 flow:['Business Automation','Jalankan dan pantau integrasi antarplatform.']
};
