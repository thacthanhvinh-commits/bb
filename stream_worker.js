// stream_worker.js
const { Client } = require('discord.js-selfbot-youtsuho-v13');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

const STREAMER_TOKEN = (process.env.STREAMER_TOKEN || '').trim();
const WATCHER_TOKEN = (process.env.WATCHER_TOKEN || '').trim();
const GUILD_ID = (process.env.GUILD_ID || '').trim();
const CHANNEL_ID = (process.env.CHANNEL_ID || '').trim();
const VIDEO_URL = (process.env.VIDEO_URL || 'https://youtu.be/KLuTLF3x9sA').trim();

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isYouTube = u => /(youtube\.com|youtu\.be)/i.test(u || '');

async function resolveDirectUrl(inputUrl) {
    if (!isYouTube(inputUrl)) {
        console.log('[Worker] Dùng link video trực tiếp:', inputUrl.slice(0, 100));
        return inputUrl;
    }

    console.log('[Worker] Đang phân giải link YouTube bằng yt-dlp...');
    const args = [
        '-g',
        '--no-playlist',
        '--no-warnings',
        '--extractor-args', 'youtube:player_client=android,web',
        '-f', '18/22/best[ext=mp4][height<=720]/best[height<=720]/best',
        inputUrl
    ];

    try {
        const { stdout, stderr } = await execFileAsync('yt-dlp', args, { timeout: 45000 });
        if (stderr) console.log('[yt-dlp stderr]', stderr.trim().slice(0, 300));
        const lines = stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (!lines.length) throw new Error('yt-dlp không trả về URL stream');
        console.log('[Worker] Đã lấy direct URL từ YouTube:', lines[0].slice(0, 100) + '...');
        return lines[0];
    } catch (err) {
        console.error('[Worker] Lỗi yt-dlp:', err.message);
        if (err.stdout) console.error('[yt-dlp stdout]', String(err.stdout).slice(0, 300));
        if (err.stderr) console.error('[yt-dlp stderr]', String(err.stderr).slice(0, 500));
        throw err;
    }
}

async function startStreamer() {
    const client = new Client({ checkUpdate: false });
    await client.login(STREAMER_TOKEN);
    await new Promise(res => client.once('ready', res));
    console.log('[Worker] Streamer logged in:', client.user?.tag || client.user?.username || client.user?.id);

    const guild = client.guilds.cache.get(GUILD_ID) || await client.guilds.fetch(GUILD_ID);
    if (!guild) throw new Error(`Guild not found: ${GUILD_ID}`);

    const channel = guild.channels.cache.get(CHANNEL_ID) || await guild.channels.fetch(CHANNEL_ID);
    if (!channel) throw new Error(`Channel not found: ${CHANNEL_ID}`);

    console.log('[Worker] Streamer đang vào voice:', channel.name || CHANNEL_ID);

    const connection = await client.voice.joinChannel(channel, {
        selfMute: false,
        selfDeaf: false,
        selfVideo: true
    });

    await sleep(2000);

    let stream = null;
    if (connection && typeof connection.createStream === 'function') {
        stream = connection.createStream();
    } else if (client.voice && typeof client.voice.createStream === 'function') {
        stream = client.voice.createStream();
    }

    if (!stream) {
        throw new Error('Không tạo được Stream (kiểm tra API discord.js-selfbot-youtsuho-v13)');
    }

    let playing = false;

    const playOnce = async () => {
        if (playing) return;
        playing = true;
        try {
            const directUrl = await resolveDirectUrl(VIDEO_URL);
            console.log('[Worker] Bắt đầu Go Live...');
            if (typeof stream.play === 'function') {
                await stream.play(directUrl);
            } else if (typeof stream.send === 'function') {
                await stream.send(directUrl);
            } else {
                throw new Error('Stream không có hàm play() hoặc send()');
            }
            console.log('[Worker] Go Live đã bật thành công!');
        } catch (e) {
            console.error('[Worker] Lỗi phát video:', e.message);
            playing = false;
            setTimeout(playOnce, 12000);
        }
    };

    if (typeof stream.on === 'function') {
        stream.on('end', () => {
            console.log('[Worker] Video kết thúc, tự lặp lại...');
            playing = false;
            setTimeout(playOnce, 2000);
        });
        stream.on('error', err => {
            console.error('[Worker] Stream error:', err?.message || err);
            playing = false;
            setTimeout(playOnce, 10000);
        });
    } else {
        // Fallback nếu stream không phát event end
        setInterval(() => {
            if (!playing) playOnce();
        }, 30 * 60 * 1000);
    }

    playOnce();
    return { client, connection, stream };
}

async function startWatcher() {
    if (!WATCHER_TOKEN) {
        console.log('[Worker] Không có Watcher Token — bỏ qua watcher.');
        return null;
    }

    const wClient = new Client({ checkUpdate: false });
    await wClient.login(WATCHER_TOKEN);
    await new Promise(res => wClient.once('ready', res));
    console.log('[Worker] Watcher logged in:', wClient.user?.tag || wClient.user?.username || wClient.user?.id);

    const guild = wClient.guilds.cache.get(GUILD_ID) || await wClient.guilds.fetch(GUILD_ID);
    if (!guild) throw new Error(`Watcher: Guild not found: ${GUILD_ID}`);

    const channel = guild.channels.cache.get(CHANNEL_ID) || await guild.channels.fetch(CHANNEL_ID);
    if (!channel) throw new Error(`Watcher: Channel not found: ${CHANNEL_ID}`);

    const connection = await wClient.voice.joinChannel(channel, {
        selfMute: true,
        selfDeaf: false, // Quan trọng: false để tính là người xem
        selfVideo: false
    });

    console.log('[Worker] Watcher đã vào voice làm người xem:', channel.name || CHANNEL_ID);
    return { client: wClient, connection };
}

async function main() {
    if (!STREAMER_TOKEN || !GUILD_ID || !CHANNEL_ID) {
        console.error('[Worker] Thiếu STREAMER_TOKEN / GUILD_ID / CHANNEL_ID');
        process.exit(1);
    }

    const streamer = await startStreamer();
    await sleep(3000);
    const watcher = await startWatcher();

    const cleanup = () => {
        console.log('[Worker] Đang dọn dẹp và thoát...');
        try { streamer?.stream?.stop?.(); } catch {}
        try { streamer?.connection?.destroy?.(); } catch {}
        try { watcher?.connection?.destroy?.(); } catch {}
        try { streamer?.client?.destroy?.(); } catch {}
        try { watcher?.client?.destroy?.(); } catch {}
        process.exit(0);
    };

    process.on('SIGTERM', cleanup);
    process.on('SIGINT', cleanup);

    await new Promise(() => {});
}

main().catch(err => {
    console.error('[Worker] Fatal:', err);
    process.exit(1);
});