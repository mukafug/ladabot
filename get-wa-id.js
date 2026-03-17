const { default: makeWASocket, useMultiFileAuthState, Browsers, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const pino = require('pino');
const readline = require('readline');
const fs = require('fs');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const question = (text) => new Promise((resolve) => rl.question(text, resolve));

let globalPhoneNumber = '';
let pairingCodeRequested = false;

async function start() {
    // Bersihkan sesi lama jika ingin ulang dengan aman
    // fs.rmSync('auth_info_baileys', { recursive: true, force: true });

    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');

    // Minta input WA bot sebelum menginisiasi koneksi!
    if (!state.creds.registered && !globalPhoneNumber) {
        const input = await question('\n👉 Masukkan nomor WA Bot (awali dengan 62, contoh: 628123456789): ');
        globalPhoneNumber = input.replace(/[^0-9]/g, '');
    }

    console.log('Menghubungkan ke server WhatsApp...\n');

    // Ngambil versi web WA terbaru biar gak ditolak
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }), // Log bawaan mati
        printQRInTerminal: false,
        browser: ['Ubuntu', 'Chrome', '20.0.04'], // Nyamar jadi Chrome Linux agar lebih stabil
        syncFullHistory: false // Tidak usah sinkron riwayat buat ambil data grup
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // Ketika server merespon dengan form QR (artinya websocket SIAP/OPEN)
        if (qr && !state.creds.registered && globalPhoneNumber && !pairingCodeRequested) {
            pairingCodeRequested = true;

            // Jeda sedikit biar websocket 100% stable sebelum request
            setTimeout(async () => {
                try {
                    const code = await sock.requestPairingCode(globalPhoneNumber);
                    console.log(`\n=========================================`);
                    console.log(`✅ KODE PAIRING KAMU : ${code}`);
                    console.log(`=========================================`);
                    console.log('Buka WA di HP > Perangkat Tertaut > Tautkan dengan Nomor Telepon');
                } catch (err) {
                    console.error('\n❌ Gagal meminta kode pairing:', err.message);
                    pairingCodeRequested = false;
                }
            }, 1500);
        }

        if (connection === 'close') {
            const statusCode = (lastDisconnect.error)?.output?.statusCode;
            const errorMsg = lastDisconnect?.error?.message || 'Unknown Error';

            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) {
                console.log(`Koneksi terputus (${statusCode} - ${errorMsg}). Mencoba hubungkan kembali...`);
                // Agar tidak limit request
                pairingCodeRequested = false;
                setTimeout(start, 5000);
            } else {
                console.log('\n❌ Sesi logout. Menghapus data login lama...');
                fs.rmSync('auth_info_baileys', { recursive: true, force: true });
                console.log('Silakan jalankan ulang script ini.');
                process.exit(0);
            }
        } else if (connection === 'open') {
            console.log('\n✅ Berhasil terhubung ke WhatsApp!\n');
            console.log('Mencari daftar grup yang kamu ikuti...\n');
            console.log('=========================================');
            try {
                const groups = await sock.groupFetchAllParticipating();
                for (const id in groups) {
                    console.log(`📌 ${groups[id].subject}`);
                    console.log(`🔑 WA_JID: ${id}\n`);
                }
                console.log('✅ Selesai! Silakan copy WA_JID di atas ke file .env kamu.');
                process.exit(0);
            } catch (err) {
                console.error('❌ Gagal mengambil daftar grup:', err.message);
                process.exit(1);
            }
        }
    });
}

start();