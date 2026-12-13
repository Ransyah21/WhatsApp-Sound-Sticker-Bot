<<<<<<< HEAD
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const { Sticker, StickerTypes } = require('wa-sticker-formatter');

// ====== FOLDER PENYIMPANAN ======
const VID_DIR = './videos';
const AUD_DIR = './audios';
const TMP_DIR = './tmp';
[VID_DIR, AUD_DIR, TMP_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d); });

const cooldown = new Set();
const cleanName = (s) => (s || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');

const AUDIO_MIME = {
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg; codecs=opus',
    '.m4a': 'audio/mp4'
};

function findAudio(name) {
    for (const ext of Object.keys(AUDIO_MIME)) {
        const p = path.join(AUD_DIR, name + ext);
        if (fs.existsSync(p)) return { file: p, mimetype: AUDIO_MIME[ext] };
    }
    return null;
}

async function startBot() {
    const {
        makeWASocket,
        useMultiFileAuthState,
        DisconnectReason,
        fetchLatestBaileysVersion,
        downloadMediaMessage,
        proto
    } = await import('@whiskeysockets/baileys');

    // Patch Baileys untuk Sound Sticker
    const { sendSoundSticker, installSoundStickerCodec } = await import('wa-sound-sticker');
    installSoundStickerCodec(proto);

    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['Bot Stiker', 'Chrome', '1.0.0']
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            console.log('\nScan QR ini pakai WhatsApp (Menu Perangkat Tertaut):');
            qrcode.generate(qr, { small: true });
        }
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) {
                console.log('Koneksi putus, nyambungin ulang...');
                startBot();
            }
        } else if (connection === 'open') {
            console.log('\n=========================================');
            console.log('[ONLINE] Bot siap! Pesan user aman, teks bot auto-clean.');
            console.log('=========================================\n');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message) return;

        const remoteJid = msg.key.remoteJid;
        const text = (
            msg.message.conversation ||
            msg.message.extendedTextMessage?.text ||
            msg.message.imageMessage?.caption ||
            msg.message.videoMessage?.caption ||
            ''
        ).trim();

        const args = text.split(/\s+/);
        const command = args[0].toLowerCase();
        const quotedMsg = msg.message.extendedTextMessage?.contextInfo?.quotedMessage;

        // Helper kirim teks dari bot yang otomatis terhapus setelah 15 detik biar nggak nyampah
        const kirimTeksSementara = async (isiTeks, detik = 15) => {
            try {
                const sent = await sock.sendMessage(remoteJid, { text: isiTeks });
                if (sent?.key) {
                    setTimeout(async () => {
                        try {
                            await sock.sendMessage(remoteJid, { delete: sent.key });
                        } catch (_) {}
                    }, detik * 1000);
                }
            } catch (_) {}
        };

        // Anti-spam cooldown 5 detik per user
        const sender = msg.key.participant || remoteJid;
        if (command.startsWith('.')) {
            if (cooldown.has(sender)) return;
            cooldown.add(sender);
            setTimeout(() => cooldown.delete(sender), 5000);
        }

        // 1. MENU BOT (Teks bot otomatis kehapus setelah 20 detik, pesan .menu lo tetap ada)
        if (command === '.menu' || command === '#menu') {
            const menuText = `╭──「 *BOT STIKER* 」
│ • *.ss* — Video jadi stiker bersuara
│ • *.ssa nama* — Gambar/video + audio
│ • *.s* — Gambar/video jadi stiker biasa
│ • *.curi* / *.hasilcuri* — Kloning stiker
│ • *.addvid* / *.v* / *.listv*
│ • *.addaudio* / *.a* / *.lista*
╰───────────────────`;
            await kirimTeksSementara(menuText, 20);
        }

        // 2. STIKER BIASA (Cuma kirim stiker, pesan lo tetap ada)
        else if (command === '.s' || command === '.stiker') {
            try {
                const targetMsg = quotedMsg ? { message: quotedMsg } : msg;
                const isImage = !!targetMsg.message?.imageMessage;
                const isVideo = !!targetMsg.message?.videoMessage;
                if (!isImage && !isVideo) return;

                const buffer = await downloadMediaMessage(targetMsg, 'buffer', {});
                const sticker = new Sticker(buffer, {
                    pack: 'Bot Stiker',
                    author: 'Bot',
                    type: StickerTypes.FULL,
                    quality: 60
                });
                await sock.sendMessage(remoteJid, await sticker.toMessage());
            } catch (err) {
                console.error('Error bikin stiker:', err);
            }
        }

        // 3. STIKER SUARA ASLI (Cuma kirim stiker tanpa teks apapun, pesan .ss lo tetap ada)
        else if (command === '.ss' || command === '.ssa') {
            let tmp;
            try {
                const target = quotedMsg ? { message: quotedMsg } : msg;
                const isVideo = !!target.message?.videoMessage;
                const isImage = !!target.message?.imageMessage;

                if (!isVideo && !isImage) return;

                const opts = { packName: 'Bot Stiker', publisher: 'Bot', emojis: ['🔊'], fit: 'cover' };

                if (command === '.ss') {
                    if (!isVideo) return;
                    opts.useVideoAudio = true;
                } else {
                    const name = cleanName(args[1]);
                    const found = name && findAudio(name);
                    if (!found) return;
                    opts.audioPath = found.file;
                }

                const buffer = await downloadMediaMessage(target, 'buffer', {});
                tmp = path.join(TMP_DIR, `${Date.now()}${isVideo ? '.mp4' : '.jpg'}`);
                fs.writeFileSync(tmp, buffer);
                opts.filePath = tmp;

                await sendSoundSticker(sock, remoteJid, opts);
            } catch (err) {
                console.error('Gagal bikin stiker suara:', err);
            } finally {
                if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp);
            }
        }

        // 4. CURI STIKER (Silent, tanpa teks)
        else if (command === '.curi') {
            try {
                if (!quotedMsg?.stickerMessage) return;
                const buffer = await downloadMediaMessage({ message: quotedMsg }, 'buffer', {});
                fs.writeFileSync('./stiker_curian.webp', buffer);
            } catch (err) {
                console.error('Gagal curi stiker:', err);
            }
        }

        // 5. TEMBAK STIKER HASIL CURIAN
        else if (command === '.hasilcuri') {
            try {
                if (!fs.existsSync('./stiker_curian.webp')) return;
                await sock.sendMessage(remoteJid, {
                    sticker: fs.readFileSync('./stiker_curian.webp')
                });
            } catch (err) {
                console.error('Gagal kirim hasil curi:', err);
            }
        }

        // 6. SIMPEN VIDEO (Silent, tanpa teks)
        else if (command === '.addvid') {
            try {
                const name = cleanName(args[1]);
                const target = quotedMsg ? { message: quotedMsg } : msg;
                if (!name || !target.message?.videoMessage) return;

                const buffer = await downloadMediaMessage(target, 'buffer', {});
                fs.writeFileSync(path.join(VID_DIR, `${name}.mp4`), buffer);
            } catch (err) {
                console.error('Gagal simpen video:', err);
            }
        }

        // 7. KIRIM VIDEO
        else if (command === '.v') {
            try {
                const name = cleanName(args[1]);
                const file = path.join(VID_DIR, `${name}.mp4`);
                if (!name || !fs.existsSync(file)) return;

                await sock.sendMessage(remoteJid, {
                    video: fs.readFileSync(file),
                    mimetype: 'video/mp4'
                });
            } catch (err) {
                console.error('Gagal kirim video:', err);
            }
        }

        // 8. DAFTAR VIDEO (Teks bot auto-hapus 15 detik)
        else if (command === '.listv') {
            const list = fs.readdirSync(VID_DIR)
                .filter(f => f.endsWith('.mp4'))
                .map(f => `• ${f.replace('.mp4', '')}`)
                .join('\n');
            if (list) await kirimTeksSementara(`*[ VIDEO ]*\n${list}`, 15);
        }

        // 9. SIMPEN AUDIO (Silent, tanpa teks)
        else if (command === '.addaudio') {
            try {
                const name = cleanName(args[1]);
                const target = quotedMsg ? { message: quotedMsg } : msg;
                const audioMsg = target.message?.audioMessage;
                if (!name || !audioMsg) return;

                const mime = audioMsg.mimetype || '';
                const ext = mime.includes('ogg') ? '.ogg' : mime.includes('mpeg') ? '.mp3' : '.m4a';
                const buffer = await downloadMediaMessage(target, 'buffer', {});
                fs.writeFileSync(path.join(AUD_DIR, `${name}${ext}`), buffer);
            } catch (err) {
                console.error('Gagal simpen audio:', err);
            }
        }

        // 10. KIRIM AUDIO
        else if (command === '.a') {
            try {
                const name = cleanName(args[1]);
                const found = name && findAudio(name);
                if (!found) return;

                await sock.sendMessage(remoteJid, {
                    audio: fs.readFileSync(found.file),
                    mimetype: found.mimetype,
                    ptt: false
                });
            } catch (err) {
                console.error('Gagal kirim audio:', err);
            }
        }

        // 11. DAFTAR AUDIO (Teks bot auto-hapus 15 detik)
        else if (command === '.lista') {
            const list = fs.readdirSync(AUD_DIR)
                .map(f => `• ${path.parse(f).name}`)
                .join('\n');
            if (list) await kirimTeksSementara(`*[ AUDIO ]*\n${list}`, 15);
        }
    });
}

=======
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const { Sticker, StickerTypes } = require('wa-sticker-formatter');

// ====== FOLDER PENYIMPANAN ======
const VID_DIR = './videos';
const AUD_DIR = './audios';
const TMP_DIR = './tmp';
[VID_DIR, AUD_DIR, TMP_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d); });

// ====== PENGATURAN (auto-link per chat) ======
const SETTINGS_FILE = './settings.json';
let settings = { autolink: {} };
try {
    settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    settings.autolink = settings.autolink || {};
} catch (_) {}
const saveSettings = () => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
// Default: OFF di semua chat (biar nggak spam). Cuma jalan lewat .ssl, kecuali dinyalain pakai .autolink on
const autoOn = (jid) => (jid in settings.autolink ? settings.autolink[jid] : false);

// ====== TEKS PESAN PROGRES (ganti sesuka lo) ======
const TEKS_PROSES = 'Kela...';
const TEKS_KELAR = 'Tah..';

// ====== UTIL ======
const cooldown = new Set();
const lastLink = new Map();       // link sosmed terakhir per chat (biar .ssl nggak perlu ngetik link)
let busy = false;                 // cuma 1 proses download/convert dalam satu waktu
let codecInstalled = false;       // biar patch Baileys nggak dipasang dobel pas reconnect
const cleanName = (s) => (s || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');

const AUDIO_MIME = {
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg; codecs=opus',
    '.m4a': 'audio/mp4'
};

function findAudio(name) {
    for (const ext of Object.keys(AUDIO_MIME)) {
        const p = path.join(AUD_DIR, name + ext);
        if (fs.existsSync(p)) return { file: p, mimetype: AUDIO_MIME[ext] };
    }
    return null;
}

const runCmd = (cmd, args, timeout = 60000) => new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 * 20 }, (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).toString().slice(-500)));
        resolve(stdout);
    });
});

// ====== LINK SOSMED ======
// Kalau ada file cookies.txt di folder bot, yt-dlp pakai itu (buat konten IG/FB yang minta login)
const COOKIES_FILE = './cookies.txt';
const ALLOWED_HOSTS = [
    'tiktok.com', 'instagram.com', 'facebook.com', 'fb.watch',
    'youtube.com', 'youtu.be', 'x.com', 'twitter.com',
    'pinterest.com', 'pinterest.co.uk', 'pin.it'
];

function extractUrl(t) {
    const m = (t || '').match(/https?:\/\/[^\s]+/i);
    return m ? m[0] : null;
}

function isAllowedUrl(u) {
    try {
        const h = new URL(u).hostname.toLowerCase();
        return ALLOWED_HOSTS.some(d => h === d || h.endsWith('.' + d));
    } catch (_) {
        return false;
    }
}

// Ambil durasi video (detik) pakai ffprobe
async function getDuration(file) {
    try {
        const o = await runCmd('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 20000);
        const d = parseFloat(o);
        return Number.isFinite(d) ? d : 0;
    } catch (_) {
        return 0;
    }
}

// atempo cuma nerima 0.5-2.0 per filter, jadi dirantai buat percepatan lebih besar
function atempoChain(f) {
    const parts = [];
    while (f > 2) { parts.push('atempo=2.0'); f /= 2; }
    parts.push(`atempo=${f.toFixed(3)}`);
    return parts.join(',');
}

// Download link pakai yt-dlp -> (opsional percepat / full frame) -> kirim stiker suara
async function linkToSoundSticker(sock, sendSoundSticker, jid, url, opts) {
    const { dur, percepat = false, kecepatan = 0, full = false } = opts;
    const id = `${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
    const rawBase = path.join(TMP_DIR, `${id}_raw`);
    const out = path.join(TMP_DIR, `${id}.mp4`);

    try {
        const ytArgs = [
            '--no-playlist',
            '--max-filesize', '40M',
            '-f', 'bv*[height<=720]+ba/b[height<=720]/b',
            '--merge-output-format', 'mp4',
            '-o', `${rawBase}.%(ext)s`
        ];
        const pakaiCookies = fs.existsSync(COOKIES_FILE);
        console.log(`[DEBUG] yt-dlp pakai cookies.txt: ${pakaiCookies ? 'YA' : 'TIDAK (file nggak ketemu di folder bot)'}`);
        if (pakaiCookies) ytArgs.push('--cookies', COOKIES_FILE);
        ytArgs.push('--', url);
        await runCmd('yt-dlp', ytArgs, 120000);

        const rawFile = fs.readdirSync(TMP_DIR)
            .find(f => f.startsWith(`${id}_raw`) && !f.endsWith('.part'));
        if (!rawFile) throw new Error('File hasil download nggak ketemu');

        const inFile = path.join(TMP_DIR, rawFile);

        // Percepat: muat seluruh video ke dalam durasi stiker (maksimal 8x)
        let factor = 1;
        if (kecepatan > 1) {
            factor = kecepatan;                       // kecepatan manual, mis. 2x
        } else if (percepat) {
            const d = await getDuration(inFile);      // otomatis: muat semua ke durasi stiker
            if (d > dur) factor = Math.min(8, d / dur);
        }
        const speedV = factor > 1 ? `,setpts=PTS/${factor.toFixed(4)}` : '';

        const ffArgs = ['-y', '-i', inFile, '-t', String(dur)];
        if (full) {
            // Full frame: video utuh (nggak dipotong), sisi kosong diisi background blur
            ffArgs.push(
                '-filter_complex',
                `[0:v]split[a][b];` +
                `[a]scale=512:512:force_original_aspect_ratio=increase,crop=512:512,boxblur=20:5[bg];` +
                `[b]scale=512:512:force_original_aspect_ratio=decrease[fg];` +
                `[bg][fg]overlay=(W-w)/2:(H-h)/2${speedV},fps=15[v]`,
                '-map', '[v]', '-map', '0:a?'
            );
        } else {
            ffArgs.push('-vf', `scale=-2:480${speedV},fps=15`);
        }
        if (factor > 1) ffArgs.push('-af', atempoChain(factor));
        ffArgs.push(
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '64k',
            '-movflags', '+faststart',
            out
        );
        await runCmd('ffmpeg', ffArgs, 120000);

        await sendSoundSticker(sock, jid, {
            filePath: out,
            useVideoAudio: true,
            fit: 'cover',
            packName: 'All In Pride',
            publisher: 'R',
            emojis: ['']
        });
    } finally {
        // bersihin semua file sementara
        for (const f of fs.readdirSync(TMP_DIR)) {
            if (f.startsWith(id)) {
                try { fs.unlinkSync(path.join(TMP_DIR, f)); } catch (_) {}
            }
        }
    }
}

async function startBot() {
    const {
        makeWASocket,
        useMultiFileAuthState,
        DisconnectReason,
        fetchLatestBaileysVersion,
        downloadMediaMessage,
        proto
    } = await import('@whiskeysockets/baileys');

    // Patch Baileys untuk Sound Sticker (cukup sekali)
    const { sendSoundSticker, installSoundStickerCodec } = await import('wa-sound-sticker');
    if (!codecInstalled) {
        installSoundStickerCodec(proto);
        codecInstalled = true;
    }

    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['Bot Stiker', 'Chrome', '1.0.0']
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            console.log('\nScan QR ini pakai WhatsApp (Menu Perangkat Tertaut):');
            qrcode.generate(qr, { small: true });
        }
        if (connection === 'close') {
            const code = lastDisconnect?.error?.output?.statusCode;
            if (code === DisconnectReason.loggedOut) {
                // Perangkat diputus dari HP -> sesi lama nggak valid, hapus & minta QR baru
                console.log('Perangkat diputus dari WhatsApp. Hapus sesi lama, siapin QR baru...');
                try { fs.rmSync('auth_info', { recursive: true, force: true }); } catch (_) {}
                startBot();
            } else {
                console.log(`Koneksi putus (kode ${code}), nyambungin ulang...`);
                startBot();
            }
        } else if (connection === 'open') {
            console.log('\n=========================================');
            console.log('[ONLINE] Bot siap! Pesan user aman, teks bot auto-clean.');
            console.log('=========================================\n');
        }
    });

    const processMessage = async (msg, type) => {
        if (!msg?.message) return;

        // Abaikan pesan lama (biar nggak nge-replay riwayat pas reconnect)
        const ts = Number(msg.messageTimestamp?.toNumber?.() ?? msg.messageTimestamp);
        if (ts && Date.now() / 1000 - ts > 60) return;
        console.log(`[DEBUG] pesan baru type=${type} fromMe=${msg.key.fromMe}`);

        const remoteJid = msg.key.remoteJid;
        const text = (
            msg.message.conversation ||
            msg.message.extendedTextMessage?.text ||
            msg.message.imageMessage?.caption ||
            msg.message.videoMessage?.caption ||
            ''
        ).trim();

        const args = text.split(/\s+/);
        const command = args[0].toLowerCase();
        console.log(`[DEBUG] chat=${remoteJid} teks="${text.slice(0, 80)}"`);
        const quotedMsg = msg.message.extendedTextMessage?.contextInfo?.quotedMessage;

        // Helper kirim teks dari bot yang otomatis terhapus setelah beberapa detik
        const kirimTeksSementara = async (isiTeks, detik = 15) => {
            try {
                const sent = await sock.sendMessage(remoteJid, { text: isiTeks });
                if (sent?.key) {
                    setTimeout(async () => {
                        try {
                            await sock.sendMessage(remoteJid, { delete: sent.key });
                        } catch (_) {}
                    }, detik * 1000);
                }
            } catch (_) {}
        };

        // Proses link -> stiker suara (dipakai .ssl dan auto-link)
        const handleLink = async (url, opts) => {
            if (busy) return kirimTeksSementara('Kela nu lain hela...', 8);
            busy = true;

            // Pesan progres: NGGAK dihapus, tapi diedit jadi TEKS_KELAR kalau udah beres
            let progress;
            try { progress = await sock.sendMessage(remoteJid, { text: TEKS_PROSES }); } catch (_) {}
            const ubahTeks = async (t) => {
                try {
                    if (progress?.key) await sock.sendMessage(remoteJid, { text: t, edit: progress.key });
                    else await sock.sendMessage(remoteJid, { text: t });
                } catch (_) {}
            };

            try {
                await linkToSoundSticker(sock, sendSoundSticker, remoteJid, url, opts);
                await ubahTeks(TEKS_KELAR);
            } catch (err) {
                console.error('Gagal stiker dari link:', err);
                const msgErr = String(err.message || '').toLowerCase();
                const butuhLogin = /available to everyone|log ?in|cookies|private|age[- ]restricted|restricted|audience/.test(msgErr);
                await ubahTeks(butuhLogin
                    ? 'Gagal Euy Kontenna Palaur'
                    : 'Gagal Ah Nyieun Stiker Sound Nage');
            } finally {
                busy = false;
            }
        };

        // Anti-spam cooldown 5 detik per user (berlaku buat command dan link otomatis)
        const sender = msg.key.participant || remoteJid;
        const linkInText = extractUrl(text);
        if (linkInText && isAllowedUrl(linkInText)) {
            lastLink.set(remoteJid, { url: linkInText, ts: Date.now() });
        }
        const isAutoLink = !command.startsWith('.') && !!linkInText && isAllowedUrl(linkInText) && autoOn(remoteJid);

        if (command.startsWith('.') || isAutoLink) {
            if (cooldown.has(sender)) {
                console.log('[DEBUG] diabaikan: cooldown 5 detik');
                return;
            }
            cooldown.add(sender);
            setTimeout(() => cooldown.delete(sender), 5000);
        }

        // 1. MENU BOT (teks bot auto-hapus 20 detik, pesan user tetap ada)
        if (command === '.m' || command === '#menu') {
            const menuText = `Daftar Perintah Bot Stiker

Stiker Suara
Ketik .ss pada video untuk mengubahnya menjadi stiker bersuara. Ketik .ssa diikuti nama audio untuk menggabungkan gambar atau video dengan audio tersimpan. Ketik .ssl untuk mengubah link TikTok, Instagram, Facebook, YouTube, X, atau Pinterest terakhir menjadi stiker suara, bisa ditambah opsi s untuk percepat otomatis, 2x untuk atur kecepatan, f agar gambar utuh tidak terpotong, atau angka 1 sampai 10 untuk durasi detik. Ketik .autolink on atau off untuk mengaktifkan stiker otomatis dari link.

Stiker Biasa dan Kloning
Ketik .s pada foto atau video untuk membuat stiker biasa. Balas stiker orang lain dengan .curi untuk menyimpannya, lalu ketik .hasilcuri untuk mengirim ulang.

Koleksi Media
Gunakan .addvid diikuti nama untuk menyimpan video, .v nama untuk mengirimnya, dan .listv untuk melihat daftar video. Gunakan .addaudio diikuti nama untuk menyimpan audio, .a nama untuk mengirimnya, dan .lista untuk melihat daftar audio.`;
            await kirimTeksSementara(menuText, 30);
        }

        // 2. TOGGLE AUTO-LINK
        else if (command === '.autolink') {
            const mode = (args[1] || '').toLowerCase();
            if (mode !== 'on' && mode !== 'off') {
                await kirimTeksSementara(`Auto-link di chat ini: *${autoOn(remoteJid) ? 'ON' : 'OFF'}*\nPakai *.autolink on* atau *.autolink off*`, 10);
            } else {
                settings.autolink[remoteJid] = mode === 'on';
                saveSettings();
                await kirimTeksSementara(`Auto-link di chat ini: *${mode.toUpperCase()}*`, 8);
            }
        }

        // 3. LINK -> STIKER SUARA (manual, atau reply pesan yang berisi link)
        else if (command === '.ssl') {
            const quotedText = quotedMsg?.conversation || quotedMsg?.extendedTextMessage?.text || '';
            let url = extractUrl(text) || extractUrl(quotedText);
            if (!url) {
                // Nggak ngetik link & nggak reply -> pakai link terakhir di chat ini (maks 10 menit lalu)
                const last = lastLink.get(remoteJid);
                if (last && Date.now() - last.ts < 10 * 60 * 1000) url = last.url;
            }
            if (!url) {
                return kirimTeksSementara('Kirim link videonya dulu, lalu ketik *.ssl* (bisa tambah: s, 2x, f, angka detik)', 10);
            }
            if (!isAllowedUrl(url)) {
                return kirimTeksSementara('Link harus dari TikTok, Instagram, Facebook, YouTube, X, atau Pinterest.', 10);
            }
            // Opsi bebas urutan. s = percepat otomatis, 2x/1.5x = kecepatan manual,
            // f = full frame, angka biasa = durasi detik. Contoh: .ssl s f <link> 8  |  .ssl 2x <link>
            const opsi = args.slice(1).map(a => a.toLowerCase().replace(/[()]/g, ''));
            const xArg = opsi.find(a => /^\d+(\.\d+)?x$/.test(a));
            const kecepatan = xArg ? Math.min(8, Math.max(1, parseFloat(xArg))) : 0;
            const percepat = opsi.some(a => ['s', 'speed', 'cepat', 'percepat', 'fast'].includes(a));
            const full = opsi.some(a => ['f', 'full', 'fullres', 'utuh', 'resolusi'].includes(a));
            const durArg = opsi.find(a => /^\d+$/.test(a));
            const dur = Math.min(10, Math.max(1, parseInt(durArg || ((percepat || kecepatan > 1) ? '10' : '6'), 10)));
            await handleLink(url, { dur, percepat, kecepatan, full });
        }

        // 4. STIKER BIASA
        else if (command === '.s' || command === '.stiker') {
            try {
                const targetMsg = quotedMsg ? { message: quotedMsg } : msg;
                const isImage = !!targetMsg.message?.imageMessage;
                const isVideo = !!targetMsg.message?.videoMessage;
                if (!isImage && !isVideo) return;

                const buffer = await downloadMediaMessage(targetMsg, 'buffer', {});
                const sticker = new Sticker(buffer, {
                    pack: 'All IN PRIDE',
                    author: 'R',
                    type: StickerTypes.FULL,
                    quality: 60
                });
                await sock.sendMessage(remoteJid, await sticker.toMessage());
            } catch (err) {
                console.error('Error bikin stiker:', err);
            }
        }

        // 5. STIKER SUARA DARI MEDIA (.ss / .ssa)
        else if (command === '.ss' || command === '.ssa') {
            let tmp;
            try {
                const target = quotedMsg ? { message: quotedMsg } : msg;
                const isVideo = !!target.message?.videoMessage;
                const isImage = !!target.message?.imageMessage;

                if (!isVideo && !isImage) return;

                const opts = { packName: 'All In Pride', publisher: 'R', emojis: [''], fit: 'cover' };

                if (command === '.ss') {
                    if (!isVideo) return;
                    opts.useVideoAudio = true;
                } else {
                    const name = cleanName(args[1]);
                    const found = name && findAudio(name);
                    if (!found) return;
                    opts.audioPath = found.file;
                }

                const buffer = await downloadMediaMessage(target, 'buffer', {});
                tmp = path.join(TMP_DIR, `${Date.now()}${isVideo ? '.mp4' : '.jpg'}`);
                fs.writeFileSync(tmp, buffer);
                opts.filePath = tmp;

                await sendSoundSticker(sock, remoteJid, opts);
            } catch (err) {
                console.error('Gagal bikin stiker suara:', err);
                await kirimTeksSementara('Gagal bikin stiker suara 😭 (cek log di terminal)', 8);
            } finally {
                if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp);
            }
        }

        // 6. CURI STIKER
        else if (command === '.curi') {
            try {
                if (!quotedMsg?.stickerMessage) return;
                const buffer = await downloadMediaMessage({ message: quotedMsg }, 'buffer', {});
                fs.writeFileSync('./stiker_curian.webp', buffer);
                await kirimTeksSementara('Kesimpen! Ketik *.hasilcuri* buat nembaknya.', 8);
            } catch (err) {
                console.error('Gagal curi stiker:', err);
            }
        }

        // 7. TEMBAK HASIL CURIAN
        else if (command === '.hasilcuri') {
            try {
                if (!fs.existsSync('./stiker_curian.webp')) return;
                await sock.sendMessage(remoteJid, { sticker: fs.readFileSync('./stiker_curian.webp') });
            } catch (err) {
                console.error('Gagal kirim hasil curi:', err);
            }
        }

        // 8. SIMPEN VIDEO
        else if (command === '.addvid') {
            try {
                const name = cleanName(args[1]);
                const target = quotedMsg ? { message: quotedMsg } : msg;
                if (!name || !target.message?.videoMessage) return;
                const buffer = await downloadMediaMessage(target, 'buffer', {});
                fs.writeFileSync(path.join(VID_DIR, `${name}.mp4`), buffer);
                await kirimTeksSementara(`Kesimpen! Panggil pakai *.v ${name}*`, 8);
            } catch (err) {
                console.error('Gagal simpen video:', err);
            }
        }

        // 9. KIRIM VIDEO
        else if (command === '.v') {
            try {
                const name = cleanName(args[1]);
                const file = path.join(VID_DIR, `${name}.mp4`);
                if (!name || !fs.existsSync(file)) return;
                // JANGAN pakai gifPlayback: true, karena bikin suaranya hilang
                await sock.sendMessage(remoteJid, { video: fs.readFileSync(file), mimetype: 'video/mp4' });
            } catch (err) {
                console.error('Gagal kirim video:', err);
            }
        }

        // 10. DAFTAR VIDEO
        else if (command === '.listv') {
            const list = fs.readdirSync(VID_DIR)
                .filter(f => f.endsWith('.mp4'))
                .map(f => `• ${f.replace('.mp4', '')}`)
                .join('\n');
            await kirimTeksSementara(list ? `*[ VIDEO ]*\n${list}` : 'Belum ada video.', 15);
        }

        // 11. SIMPEN AUDIO
        else if (command === '.addaudio') {
            try {
                const name = cleanName(args[1]);
                const target = quotedMsg ? { message: quotedMsg } : msg;
                const audioMsg = target.message?.audioMessage;
                if (!name || !audioMsg) return;
                const mime = audioMsg.mimetype || '';
                const ext = mime.includes('ogg') ? '.ogg' : mime.includes('mpeg') ? '.mp3' : '.m4a';
                const buffer = await downloadMediaMessage(target, 'buffer', {});
                fs.writeFileSync(path.join(AUD_DIR, `${name}${ext}`), buffer);
                await kirimTeksSementara(`Kesimpen! Panggil pakai *.a ${name}*`, 8);
            } catch (err) {
                console.error('Gagal simpen audio:', err);
            }
        }

        // 12. KIRIM AUDIO
        else if (command === '.a') {
            try {
                const name = cleanName(args[1]);
                const found = name && findAudio(name);
                if (!found) return;
                await sock.sendMessage(remoteJid, {
                    audio: fs.readFileSync(found.file),
                    mimetype: found.mimetype,
                    ptt: false
                });
            } catch (err) {
                console.error('Gagal kirim audio:', err);
            }
        }

        // 13. DAFTAR AUDIO
        else if (command === '.lista') {
            const list = fs.readdirSync(AUD_DIR)
                .map(f => `• ${path.parse(f).name}`)
                .join('\n');
            await kirimTeksSementara(list ? `*[ AUDIO ]*\n${list}` : 'Belum ada audio.', 15);
        }

        // 14. AUTO-LINK: pesan biasa yang berisi link sosmed -> stiker suara
        else if (isAutoLink) {
            await handleLink(linkInText, { dur: 6 });
        }
    };

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        console.log(`[DEBUG] upsert type=${type} jumlah=${messages.length}`);
        for (const m of messages) {
            try {
                await processMessage(m, type);
            } catch (err) {
                console.error('Error proses pesan:', err);
            }
        }
    });
}

>>>>>>> 0b49149 (Update index.js dan README)
startBot();