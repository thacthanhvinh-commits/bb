// stream_worker.js
const { Client } = require('discord.js-selfbot-v13');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

const STREAMER_TOKEN = process.env.STREAMER_TOKEN;
const WATCHER_TOKEN = (process.env.WATCHER_TOKEN || '').trim();
const GUILD_ID = process.env.GUILD_ID;
const CHANNEL_ID = process.env.CHANNEL_ID;
const VIDEO_URL = (process.env.VIDEO_URL || 'https://youtu.be/KLuTLF3x9sA').trim();

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isYouTube = u => /(youtube\.com|youtu\.be)/i.test(u || '');

async function resolveDirectUrl(inputUrl) {
    if (!isYouTube(inputUrl)) return inputUrl;
    console.log('[Worker] Đang lấy link stream trực tiếp từ YouTube bằng yt-dlp...');
    const args = [
        '-g',
        '--no-playlist',
        '--no-warnings',
        '--extractor-args', 'youtube:player_client=android,web',
        '-f', '18/22/best[acodec!=none][vcodec!=none][height<=720]/best[height<=720]/best',
        inputUrl
    ];
    const { stdout } = await execFileAsync('yt-dlp', args, { timeout: 45000 });
    const lines = stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!lines.length) throw new Error('yt-dlp không trả về URL stream');
    console.log('[Worker] Đã lấy direct URL từ YouTube (ưu tiên 720p/360p có sẵn audio)');
    return lines[0];
}

async function startStreamer() {
    const client = new Client({ checkUpdate: false });
    await client.login(STREAMER_TOKEN);
    await new Promise(res => client.once('ready', res));
    console.log('[Worker] Streamer logged in:', client.user?.tag || client.user?.username);

    const guild = client.guilds.cache.get(GUILD_ID) || await client.guilds.fetch(GUILD_ID);
    if (!guild) throw new Error('Guild not found');
    const channel = guild.channels.cache.get(CHANNEL_ID) || await guild.channels.fetch(CHANNEL_ID);
    if (!channel) throw new Error('Channel not found');

    const connection = client.voice.joinChannel(channel, {
        selfMute: false,
        selfDeaf: false,
        selfVideo: true
    });
    await sleep(1500);

    let stream = null;
    if (typeof connection?.createStream === 'function') {
        stream = connection.createStream();
    } else if (typeof client.voice?.createStream === 'function') {
        stream = client.voice.createStream();
    }
    if (!stream) throw new Error('Không tạo được Stream (kiểm tra discord.js-selfbot-v13)');

    let playing = false;
    const playOnce = async () => {
        if (playing) return;
        playing = true;
        try {
            const directUrl = await resolveDirectUrl(VIDEO_URL);
            console.log('[Worker] Bật Go Live:', isYouTube(VIDEO_URL) ? 'YouTube URL' : directUrl.slice(0, 90));
            if (typeof stream.play === 'function') {
                stream.play(directUrl);
            } else if (typeof stream.send === 'function') {
                stream.send(directUrl);
            }
        } catch (e) {
            console.error('[Worker] Lỗi phát video:', e.message);
            playing = false;
            setTimeout(playOnce, 12000);
        }
    };

    if (typeof stream.on === 'function') {
        stream.on('end', () => {
            console.log('[Worker] Hết video, tự lặp lại...');
            playing = false;
            setTimeout(playOnce, 2000);
        });
        stream.on('error', err => {
            console.error('[Worker] Stream error:', err?.message || err);
            playing = false;
            setTimeout(playOnce, 10000);
        });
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
    console.log('[Worker] Watcher logged in:', wClient.user?.tag || wClient.user?.username);

    const guild = wClient.guilds.cache.get(GUILD_ID) || await wClient.guilds.fetch(GUILD_ID);
    if (!guild) throw new Error('Watcher: Guild not found');
    const channel = guild.channels.cache.get(CHANNEL_ID) || await guild.channels.fetch(CHANNEL_ID);
    if (!channel) throw new Error('Watcher: Channel not found');

    const connection = wClient.voice.joinChannel(channel, {
        selfMute: true,
        selfDeaf: false,
        selfVideo: false
    });
    console.log('[Worker] Watcher đã vào phòng voice (selfDeaf=false để tính là người xem)');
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