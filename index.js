require('dotenv').config();
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const { Client, GatewayIntentBits, WebhookClient } = require('discord.js');
const pino = require('pino');
const readline = require('readline');
const axios = require('axios');
const fs = require('fs');

// ==========================================
// MAPPING: WA -> Discord Webhook
// ==========================================
const waToDcRouting = [
    { tags: ['#ccannouncement', 'announ'], url: process.env.WEBHOOK_ANNOUNCEMENT },
    { tags: ['#ccdaily', 'today', 'update'], url: process.env.WEBHOOK_DAILY_UPDATE },
    { tags: ['#cc2d', '2d', 'review'], url: process.env.WEBHOOK_ART_2D },
    { tags: ['#cc3dmodel', '3d model'], url: process.env.WEBHOOK_3D_MODEL },
    { tags: ['#cc3danim', '3d anim'], url: process.env.WEBHOOK_3D_ANIM },
    { tags: ['#ccvfx', 'vfx'], url: process.env.WEBHOOK_VFX },
    { tags: ['#ccui', 'ui'], url: process.env.WEBHOOK_UI },
    { tags: ['#ccprog', '#cccode', 'code', 'script'], url: process.env.WEBHOOK_PROGRAMMING },
    { tags: ['#ccaudio', '#ccmusic', 'audio'], url: process.env.WEBHOOK_AUDIO_MUSIC },
    { tags: ['#ccqa', '#ccbug', 'qa'], url: process.env.WEBHOOK_QA },
    { tags: ['#ccschedule', 'schedule'], url: process.env.WEBHOOK_SCHEDULE }
];

function getDiscordWebhook(text) {
    if (!text) return null;
    const lowerText = text.toLowerCase();
    for (const route of waToDcRouting) {
        if (route.tags.some(tag => lowerText.includes(tag))) {
            return route.url;
        }
    }
    return null;
}

// ==========================================
// MAPPING: Discord Channel -> WA Group
// ==========================================
const dcToWaRouting = {
    [process.env.CH_ANNOUNCEMENT]: { jid: process.env.WA_JID_LOGS, tag: '#ccannouncement' },
    [process.env.CH_DAILY_UPDATE]: { jid: process.env.WA_JID_LOGS, tag: '#ccdaily' },
    [process.env.CH_SCHEDULE]: { jid: process.env.WA_JID_LOGS, tag: '#ccschedule' },

    [process.env.CH_ART_2D]: { jid: process.env.WA_JID_PROD, tag: '#cc2d' },
    [process.env.CH_3D_MODEL]: { jid: process.env.WA_JID_PROD, tag: '#cc3dmodel' },
    [process.env.CH_3D_ANIM]: { jid: process.env.WA_JID_PROD, tag: '#cc3danim' },
    [process.env.CH_VFX]: { jid: process.env.WA_JID_PROD, tag: '#ccvfx' },
    [process.env.CH_UI]: { jid: process.env.WA_JID_PROD, tag: '#ccui' },
    [process.env.CH_PROGRAMMING]: { jid: process.env.WA_JID_PROD, tag: '#ccprog' },
    [process.env.CH_AUDIO_MUSIC]: { jid: process.env.WA_JID_PROD, tag: '#ccaudio' },
    [process.env.CH_QA]: { jid: process.env.WA_JID_PROD, tag: '#ccqa' }
};

// ==========================================
// SETUP CLI & DISCORD
// ==========================================
// Setup readline for PAIRING CODE input
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const question = (text) => new Promise((resolve) => rl.question(text, resolve));

// Global waSocket object for Discord Events
let waSocket = null;
let pairingCodeRequested = false;

// Discord Bot initialization
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

client.on('ready', () => {
    console.log(`[DISCORD] ✅ Terhubung sebagai ${client.user.tag}`);
});

// ==========================================
// LOGIC: DISCORD -> WHATSAPP
// ==========================================
client.on('messageCreate', async (message) => {
    // 1. Guard against bot loops
    if (message.author.bot) return;

    console.log(`[DEBUG] Pesan Discord diterima di Channel: ${message.channelId} | Pengirim: ${message.author.username} | Teks: ${message.content}`);

    // 2. Check if the message is from one of the mapped channels
    const targetRoute = dcToWaRouting[message.channelId];
    if (!targetRoute) {
        console.log(`[DEBUG] Channel ID ${message.channelId} tidak ada di dcToWaRouting, mengabaikan...`);
        return;
    }

    // WA Client must be connected to send
    if (!waSocket) {
        console.log("[WARNING] Message ignored, WA logic is not ready yet.");
        return;
    }

    try {
        const username = message.author.username;
        const textContent = message.content;

        // 3. Format Message Teks -> 🎮 {username}: {text}
        let finalMessageStr = `🎮 ${username}:`;
        if (textContent.trim()) {
            finalMessageStr += `\n${textContent}`;
        }

        // 4. Handle Attachments / Media
        if (message.attachments.size > 0) {
            for (const [id, attachment] of message.attachments) {
                try {
                    // Download media as buffer
                    const response = await axios.get(attachment.url, { responseType: 'arraybuffer' });
                    const fileBuffer = Buffer.from(response.data, 'binary');
                    const mimeType = attachment.contentType || '';

                    // Send to WA
                    if (mimeType.startsWith('image/')) {
                        await waSocket.sendMessage(targetRoute.jid, { image: fileBuffer, caption: finalMessageStr });
                    } else if (mimeType.startsWith('video/')) {
                        await waSocket.sendMessage(targetRoute.jid, { video: fileBuffer, caption: finalMessageStr });
                    } else {
                        // General document
                        await waSocket.sendMessage(targetRoute.jid, {
                            document: fileBuffer,
                            mimetype: mimeType,
                            fileName: attachment.name,
                            caption: finalMessageStr
                        });
                    }
                    console.log(`[DC -> WA] Media sent to WA from ${username}`);
                } catch (dlErr) {
                    console.error("[DC -> WA] Gagal mengirim media:", dlErr.message);
                }
            }
        } else {
            // Text only
            await waSocket.sendMessage(targetRoute.jid, { text: finalMessageStr });
            console.log(`[DC -> WA] Text sent to WA from ${username}`);
        }
    } catch (err) {
        console.error("[DC -> WA] Error memproses event messageCreate:", err.message);
    }
});

// ==========================================
// LOGIC: WHATSAPP INIT & WHATSAPP -> DISCORD
// ==========================================
async function startWABot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');

    // 1. Ask for Phone Number FIRST before initiating the socket if not registered.
    let phoneNumber = '';

    // Default state.creds.registered doesn't exist on first install, so we check if me object exists.
    const isRegistered = !!state.creds.me;

    if (!isRegistered) {
        console.log("\n[WA] Sesi belum ada. Meminta Pairing Code...");
        const inputNum = await question("Masukkan Nomor HP Bot WhatsApp (Contoh: 6281234567890): ");
        phoneNumber = inputNum.replace(/[^0-9]/g, ''); // Ensure only numbers are passed
    }

    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: false, // We must use Pairing Code specifically!
        logger: pino({ level: 'silent' }), // Hide noisy Baileys logs
        browser: ['Ubuntu', 'Chrome', '20.0.04']
    });

    waSocket = sock;

    // WA Connection Update Event
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;

        // Only request the pairing code if the connection asks for a QR 
        // (which means websocket is fully OPEN and waiting for auth).
        if (qr && !isRegistered && phoneNumber && !pairingCodeRequested) {
            pairingCodeRequested = true;

            setTimeout(async () => {
                try {
                    const code = await sock.requestPairingCode(phoneNumber);
                    console.log(`\n=========================================`);
                    console.log(`✅ WA PAIRING CODE KAMU : ${code}`);
                    console.log(`=========================================`);
                    console.log('Catatan: Masukkan kode di atas pada fitur Tautkan Perangkat di WhatsApp Anda.\n');
                } catch (err) {
                    console.error('\n❌ Gagal meminta kode pairing:', err.message);
                    pairingCodeRequested = false;
                }
            }, 1500);
        }

        if (connection === 'close') {
            const statusCode = (lastDisconnect.error)?.output?.statusCode;

            // 405 is "Method Not Allowed" (often rate limit or conflict during pairing).
            // Do not reconnect on 405, let the user manually run it again.
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut && statusCode !== 405;

            console.log('[WA] Koneksi terputus. Status Code:', statusCode, 'Reconnect:', shouldReconnect);

            if (shouldReconnect) {
                pairingCodeRequested = false;
                startWABot();
            } else if (statusCode === 405) {
                console.log("\n[WA] KONEKSI DIBLOKIR SEMENTARA OLEH WHATSAPP (Error 405).");
                console.log("-> Silakan STOP terminal ini (Ctrl + C).");
                console.log("-> Hapus folder 'auth_info_baileys'.");
                console.log("-> Tunggu 1-2 menit lalu coba jalankan 'node index.js' lagi.\n");
                process.exit(1);
            } else {
                console.log("[WA] Sesi telah log out. Silakan hapus folder 'auth_info_baileys' dan jalankan ulang untuk pairing.");
                process.exit(1);
            }
        } else if (connection === 'open') {
            console.log('[WA] ✅ WhatsApp Berhasil Terhubung!');
        }
    });

    // Save WA sessions continuously
    sock.ev.on('creds.update', saveCreds);

    // ==========================================
    // LOGIC: WA -> DISCORD EVENT
    // ==========================================
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        const msg = messages[0];
        if (!msg.message) return; // Ignore missing message body

        const remoteJid = msg.key.remoteJid;
        const isFromBot = msg.key.fromMe;
        const isFromLogsOrProd = remoteJid === process.env.WA_JID_LOGS || remoteJid === process.env.WA_JID_PROD;

        console.log(`[DEBUG] Pesan WA diterima dari JID: ${remoteJid} | isFromBot: ${isFromBot} | Valid Group: ${isFromLogsOrProd}`);

        // Ensure we only process messages from the monitored groups.
        if (!isFromLogsOrProd) return;

        // Extract Message Body or Caption safely
        let messageBody = msg.message;
        if (messageBody.ephemeralMessage) {
            messageBody = messageBody.ephemeralMessage.message;
        }

        let messageText =
            messageBody?.conversation ||
            messageBody?.extendedTextMessage?.text ||
            messageBody?.imageMessage?.caption ||
            messageBody?.videoMessage?.caption ||
            messageBody?.documentMessage?.caption || '';

        console.log(`[DEBUG] Teks terekstrak dari WA: "${messageText}"`);

        // --- ANTI-LOOP GUARD ---
        // If this message was actually forwarded by the bot FROM Discord, ignore it.
        if (isFromBot && messageText.startsWith('🎮 ')) return;

        // 1. Identify Target Webhook based on Hashtags
        const targetWebhookUrl = getDiscordWebhook(messageText);
        if (!targetWebhookUrl) return; // No matching tag, skip the message

        // 2. Extract Senders profile (Spoofing purposes)
        const pushName = msg.pushName || 'Unknown WA User';
        const senderJid = msg.key.participant || msg.key.remoteJid;

        let avatarUrl;
        try {
            avatarUrl = await sock.profilePictureUrl(senderJid, 'image');
        } catch (error) {
            // Profile picture is usually hidden or restricted; default behavior will take place.
        }

        // 3. Extract Attached Media as Buffers
        let fileBuffer = null;
        let fileName = null;

        const isMedia = messageBody?.imageMessage || messageBody?.videoMessage || messageBody?.documentMessage;
        if (isMedia) {
            try {
                // Warning: the user requested downloading media, which can be large.
                fileBuffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });

                // Set default filenames based on mimetype
                if (messageBody?.imageMessage) fileName = 'image.jpeg';
                else if (messageBody?.videoMessage) fileName = 'video.mp4';
                else if (messageBody?.documentMessage) {
                    fileName = messageBody.documentMessage.fileName || 'document.bin';
                }
            } catch (error) {
                console.error("[WA -> DC] Gagal mendownload media:", error.message);
            }
        }

        // 4. Send the Request to Discord using WebhookClient
        try {
            const whClient = new WebhookClient({ url: targetWebhookUrl });
            const payload = {
                username: pushName,
                avatarURL: avatarUrl,
            };

            if (messageText) payload.content = messageText;
            if (fileBuffer) payload.files = [{ attachment: fileBuffer, name: fileName }];

            // Edge cases: No text & no files means it's an unhandled message variation like poll or sticky.
            if (!payload.content && !payload.files) return;

            await whClient.send(payload);
            console.log(`[WA -> DC] Forwarded message from ${pushName} to webhook successfully.`);
        } catch (discordErr) {
            console.error("[WA -> DC] Gagal mengirim payload ke Webhook Discord:", discordErr.message);
        }
    });
}

// ==========================================
// START BOTH CLIENTS
// ==========================================
client.login(process.env.DISCORD_TOKEN);
startWABot();
