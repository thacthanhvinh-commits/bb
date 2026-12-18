// ============================================================
// IMPORTS & CONFIG
// ============================================================
const { Client, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ActivityType, AttachmentBuilder } = require('discord.js');
const { joinVoiceChannel } = require('@discordjs/voice');
const WebSocket = require('ws');
const axios = require('axios');
const chalk = require('chalk');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('crypto');

let BOT_TOKEN = process.env.DISCORD_TOKEN || process.env.Dxt;
if (!BOT_TOKEN && fs.existsSync('bot_token.txt')) BOT_TOKEN = fs.readFileSync('bot_token.txt', 'utf8').trim();
if (!BOT_TOKEN) { console.error(chalk.red('❌ Thiếu DISCORD_TOKEN!')); process.exit(1); }

const GATEWAY_URL = 'wss://gateway.discord.gg/?v=9&encoding=json';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const escapeMarkdown = t => !t ? '' : String(t).replace(/\*/g, '∗').replace(/_/g, '＿');
const truncate = (s, m = 1000) => !s ? '' : (s.length <= m ? s : s.slice(0, m - 3) + '...');
const truncateLinesSafe = (s, m = 1000) => { if (!s) return ''; if (s.length <= m) return s; const c = s.slice(0, m); const n = c.lastIndexOf('\n'); return n > 0 ? c.slice(0, n) : c; };
const randomHex = n => crypto.randomBytes(n).toString('hex');
const shuffleArray = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const logInfo = m => console.log(chalk.greenBright(`  ${m}`));
const logError = m => console.log(chalk.redBright(`  ${m}`));

async function checkUserToken(token, isBot = false) {
    try {
        const res = await axios.get('https://discord.com/api/v9/users/@me', {
            headers: { Authorization: isBot ? `Bot ${token}` : token, 'User-Agent': 'Mozilla/5.0' },
            timeout: 6000
        });
        return res.status === 200 ? (res.data.global_name || res.data.username || 'Unknown') : null;
    } catch { return null; }
}

// ============================================================
// STATE MAPS
// ============================================================
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
const stopFlagsSession = new Map();
const hypeHouseMap = new Map();
const sessions = new Map();
const userConnections = new Map();
const userHistory = new Map();
const activeHistoryMessages = new Map();
const userGroupMessages = new Map();
const pendingNhayData = new Map();
const pendingBagegeData = new Map();
const pendingStreamData = new Map();
const spamSessions = new Map();
const streamSessions = new Map();
let botVoiceConnection = null;

// ============================================================
// VOICE / STREAM / SPOTIFY HELPERS
// ============================================================
const SPOTIFY_TRACKS = [
  { song: "bé bo", artist: "bé bo", album: "bé bo", track_id: "7GX5flRQZVHqQUqnSh9HJK", album_id: "l1XYcKePx7dqKAsOxDOBHw", duration_ms: 251667 },
  { song: "Chuyện Chúng Ta Sau Này", artist: "bé bo", album: "Chuyện Chúng Ta Sau Này", track_id: "1kHBzBLFOoGHSMCe6w0bqM", album_id: "0IFbAAoRc65CIg4DNGTpX", duration_ms: 256000 },
];
const GAME_LIST = [{ name: "Garena Free Fire" }, { name: "PUBG: BATTLEGROUNDS" }, { name: "League of Legends" }, { name: "Valorant" }, { name: "Genshin Impact" }];
const CUSTOM_APP_ID = "1535223041074667533";

function makePresence(track, startMs, game, gameStart) {
    const endMs = startMs + (track ? track.duration_ms : 180000);
    const acts = [];
    if (game && gameStart) acts.push({ type: 0, id: `game:${CUSTOM_APP_ID}`, name: game.name, application_id: CUSTOM_APP_ID, timestamps: { start: Math.floor(gameStart * 1000) }, flags: 0 });
    if (track) acts.push({ type: 2, id: 'spotify:1', name: 'Spotify', state: track.artist, details: track.song, flags: 48, session_id: randomHex(16), sync_id: track.track_id, timestamps: { start: startMs, end: endMs }, assets: { large_image: `spotify:${track.album_id}`, large_text: track.album }, party: { id: `spotify:${Math.floor(Math.random() * 1e17)}` } });
    return { op: 3, d: { since: null, status: 'online', afk: false, activities: acts } };
}

function createVoiceWS(token, name, guildId, channelId, userId, opts = {}) {
    const { selfStream = false, withSpotify = false, isBot = false } = opts;
    const connId = `${userId}_${Date.now()}_${randomHex(3)}`;
    let ws = null, voiceWs = null, hbTimer = null, voiceHb = null, vSession = null, seq = null, resumeUrl = null, vToken = null, vEndpoint = null, streamTask = null, cancelled = false;
    const authToken = isBot ? `Bot ${token}` : token;

    const sendVoiceState = () => {
        if (ws?.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({
            op: 4,
            d: {
                guild_id: guildId,
                channel_id: channelId,
                self_mute: opts.watcher ? true : false,
                self_deaf: opts.watcher ? true : false,
                self_video: false,
                self_stream: selfStream
            }
        }));
    };

    const connectVoice = () => {
        if (cancelled || !vEndpoint || !vToken || !vSession) return;
        if (voiceWs) { try { voiceWs.close(); } catch {} }
        const cleanEndpoint = vEndpoint.replace(/^wss:\/\//, '').replace(/^https:\/\//, '');
        const url = `wss://${cleanEndpoint}/?v=4`;
        voiceWs = new WebSocket(url);
        voiceWs.on('message', raw => {
            try {
                const p = JSON.parse(raw);
                if (p.op === 8) {
                    voiceWs.send(JSON.stringify({ op: 0, d: { server_id: guildId, user_id: userId, session_id: vSession, token: vToken } }));
                    if (voiceHb) clearInterval(voiceHb);
                    voiceHb = setInterval(() => { if (voiceWs?.readyState === WebSocket.OPEN) voiceWs.send(JSON.stringify({ op: 3, d: Date.now() })); }, p.d.heartbeat_interval || 13750);
                } else if (p.op === 2) {
                    if (selfStream) {
                        const sendGoLive = () => {
                            if (cancelled || voiceWs?.readyState !== WebSocket.OPEN) return;
                            voiceWs.send(JSON.stringify({ op: 18, d: { type: 'guild', guild_id: guildId, channel_id: channelId, preferred_region: 'vietnam', quality: 100, framerate: 30, width: 1280, height: 720, rtc_connection_id: crypto.randomUUID() } }));
                            voiceWs.send(JSON.stringify({ op: 5, d: { speaking: 1, delay: 0, ssrc: p.d?.ssrc || 1 } }));
                        };
                        sendGoLive();
                        const goLiveTimer = setInterval(() => {
                            if (cancelled || voiceWs?.readyState !== WebSocket.OPEN) { clearInterval(goLiveTimer); return; }
                            sendGoLive();
                        }, 20000);
                    }
                }
            } catch {}
        });
        voiceWs.on('close', () => { if (voiceHb) clearInterval(voiceHb); });
        voiceWs.on('error', () => {});
    };

    const connect = () => {
        if (cancelled) return;
        ws = new WebSocket(resumeUrl ? `${resumeUrl}?v=9&encoding=json` : GATEWAY_URL);
        ws.on('message', async raw => {
            try {
                const p = JSON.parse(raw); const { op, t, s, d } = p; if (s) seq = s;
                if (op === 10) {
                    if (hbTimer) clearInterval(hbTimer);
                    hbTimer = setInterval(() => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 1, d: null })); }, d.heartbeat_interval);
                    if (vSession && resumeUrl) ws.send(JSON.stringify({ op: 6, d: { token: authToken, session_id: vSession, seq } }));
                    else ws.send(JSON.stringify({ op: 2, d: { token: authToken, properties: { os: 'Windows', browser: 'Discord Client', device: '' }, intents: 0 } }));
                } else if (t === 'READY') {
                    vSession = d.session_id; resumeUrl = d.resume_gateway_url;
                    sendVoiceState();
                    if (withSpotify && !streamTask) streamTask = spotifyLoop(ws, name);
                } else if (t === 'RESUMED') {
                    sendVoiceState();
                    if (withSpotify && !streamTask) streamTask = spotifyLoop(ws, name);
                } else if (t === 'VOICE_SERVER_UPDATE') {
                    vToken = d.token; vEndpoint = d.endpoint;
                    setTimeout(connectVoice, 500);
                } else if (op === 7) ws.close();
                else if (op === 9) { if (!d) { vSession = null; resumeUrl = null; seq = null; } setTimeout(() => ws.close(), 4000); }
            } catch (e) {}
        });
        ws.on('close', code => {
            if (hbTimer) clearInterval(hbTimer);
            streamTask = null;
            if (voiceWs) { try { voiceWs.close(); } catch {} voiceWs = null; }
            if (!cancelled && code !== 1000) setTimeout(connect, 3000);
        });
        ws.on('error', () => { try { ws.close(); } catch {} });
    };

    connect();
    return {
        id: connId, token, name, guildId, channelId, userId,
        type: selfStream ? 'stream' : (withSpotify ? 'sword' : 'afk'),
        cancel: () => {
            cancelled = true;
            if (hbTimer) clearInterval(hbTimer);
            if (voiceHb) clearInterval(voiceHb);
            try { ws?.close(1000); } catch {}
            try { voiceWs?.close(1000); } catch {}
        }
    };
}

async function spotifyLoop(ws, displayName) {
    let playlist = shuffleArray([...SPOTIFY_TRACKS]), idx = 0, gamePool = shuffleArray([...GAME_LIST]), gameIdx = 0;
    let game = gamePool[0], gameStart = Date.now() / 1000;
    while (ws?.readyState === WebSocket.OPEN) {
        try {
            if (Date.now() / 1000 - gameStart >= 3 * 3600) { gameIdx++; game = gamePool[gameIdx % gamePool.length]; gameStart = Date.now() / 1000; }
            const track = playlist[idx % playlist.length];
            ws.send(JSON.stringify(makePresence(track, Date.now(), game, gameStart)));
            await sleep(track.duration_ms + 1000); idx++;
        } catch { break; }
    }
}

// ============================================================
// STREAM BADGE FARMER
// ============================================================
async function startStreamFarm(userId, guildId, channelId, streamerToken, watcherToken, hoursLimit, onStatus, stopRow) {
    let streamerUser = null, streamerName = null;
    try {
        const r = await axios.get('https://discord.com/api/v9/users/@me', { headers: { Authorization: streamerToken, 'User-Agent': 'Mozilla/5.0' }, timeout: 8000 });
        streamerUser = r.data; streamerName = r.data.global_name || r.data.username || 'Unknown';
    } catch { return { ok: false, msg: '❌ Streamer Token không hợp lệ!' }; }

    let watcherUser = null, watcherName = 'Bot chính';
    const hasWatcher = !!(watcherToken && watcherToken.trim());

    if (hasWatcher) {
        try {
            const wr = await axios.get('https://discord.com/api/v9/users/@me', { headers: { Authorization: watcherToken.trim(), 'User-Agent': 'Mozilla/5.0' }, timeout: 8000 });
            watcherUser = wr.data; watcherName = wr.data.global_name || wr.data.username || 'Unknown';
        } catch { return { ok: false, msg: '❌ Watcher Token không hợp lệ!' }; }
    }

    const stopFlag = { stop: false };
    const sessionId = `stream_${Date.now()}_${randomHex(3)}`;
    let currentStreamer = null, watcherCancel = null;

    const spawnStreamer = () => {
        if (currentStreamer) currentStreamer.cancel();
        currentStreamer = createVoiceWS(streamerToken, streamerName, guildId, channelId, streamerUser.id, { selfStream: true });
    };
    spawnStreamer();

    if (hasWatcher && watcherUser) {
        const wConn = createVoiceWS(watcherToken.trim(), watcherName, guildId, channelId, watcherUser.id, { selfStream: false, watcher: true });
        watcherCancel = wConn.cancel;
    } else {
        try {
            const guild = client.guilds.cache.get(guildId);
            if (guild) {
                const ch = guild.channels.cache.get(channelId);
                if (ch && ch.type === 2) {
                    botVoiceConnection = joinVoiceChannel({ channelId, guildId, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true, selfMute: true });
                    watcherCancel = () => { try { botVoiceConnection?.destroy(); botVoiceConnection = null; } catch {} };
                }
            }
        } catch {}
    }

    const sessionData = {
        stopFlag,
        cancel: () => {
            stopFlag.stop = true;
            if (currentStreamer) currentStreamer.cancel();
            if (watcherCancel) watcherCancel();
        }
    };
    streamSessions.set(sessionId, sessionData);

    const startMs = Date.now();
    const limitMs = hoursLimit > 0 ? hoursLimit * 3600 * 1000 : Infinity;

    (async () => {
        let lastSpawn = Date.now();
        while (!stopFlag.stop) {
            await sleep(60000);
            if (stopFlag.stop) break;
            const elapsed = Date.now() - startMs;
            if (elapsed >= limitMs) {
                if (onStatus) await onStatus(`✅ Hoàn tất treo Stream **${hoursLimit}h** cho **${escapeMarkdown(streamerName)}** (Watcher: **${escapeMarkdown(watcherName)}**). Chờ 24–48h để Discord đồng bộ badge.`, null);
                sessionData.cancel();
                streamSessions.delete(sessionId);
                return;
            }
            if (Date.now() - lastSpawn >= 45 * 60 * 1000) {
                lastSpawn = Date.now();
                spawnStreamer();
            }
            const doneH = (elapsed / 3600000).toFixed(2);
            console.log(chalk.cyan(`[StreamFarm] ${streamerName} | Watcher: ${watcherName} | Đã chạy: ${doneH}h`));
            if (onStatus && elapsed < 14 * 60 * 1000) {
                await onStatus(`🔴 **Đang treo Stream (Go Live)**\n• Streamer: **${escapeMarkdown(streamerName)}**\n• Watcher: **${escapeMarkdown(watcherName)}**\n• Kênh: <#${channelId}>\n• Đã chạy: **${doneH}h**${hoursLimit > 0 ? ` / ${hoursLimit}h` : ''}\n*(Sau 15 phút tiến độ chỉ ghi ra Log Railway)*`, stopRow);
            }
        }
    })();

    return { ok: true, sessionId, streamerName, watcherName };
}

// ============================================================
// ORB QUEST FARMER
// ============================================================
const apiBase = "https://discord.com/api/v9";
const PROGRESS_INTERVAL = 2000, autoAccept = true, CONCURRENT_QUESTS = true, REQUEST_TIMEOUT = 30000, DASHBOARD_UPDATE_INTERVAL = 5000;
const GIF_URL = "https://cdn.discordapp.com/attachments/1497462771271336051/1533829815029862450/copy_7E2D8EB1-6ED1-4764-8F31-AAE3C5FAE32A.gif";
const supportedTasks = ["WATCH_VIDEO", "PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP", "PLAY_ACTIVITY", "WATCH_VIDEO_ON_MOBILE"];

async function fetchLatestBuildNumber() {
    const fallback = 504649;
    try {
        const controller = new AbortController(); setTimeout(() => controller.abort(), 12000);
        const res = await fetch("https://discord.com/app", { headers: { "User-Agent": "Mozilla/5.0" }, signal: controller.signal });
        const text = await res.text();
        const envMatch = text.match(/GLOBAL_ENV\s*=\s*({.*?});/);
        if (envMatch) { try { const env = JSON.parse(envMatch[1]); if (env.buildNumber) return parseInt(env.buildNumber); } catch {} }
        const scripts = [...text.matchAll(/src="\/assets\/([^"]+\.js)"/g)].map(m => m[1]);
        for (const asset of scripts.slice(-6).reverse()) {
            try {
                const body = await (await fetch(`https://discord.com/assets/${asset}`, { headers: { "User-Agent": "Mozilla/5.0" } })).text();
                const m = body.match(/buildNumber["\s:]+["\s]*(\d{5,7})/); if (m) return parseInt(m[1]);
            } catch {}
        }
    } catch {}
    return fallback;
}
function makeSuperProperties(bn) {
    return Buffer.from(JSON.stringify({ os: "Windows", browser: "Discord Client", release_channel: "stable", client_version: "1.0.9175", os_version: "10.0.26100", os_arch: "x64", app_arch: "x64", system_locale: "en-US", browser_user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36", browser_version: "32.2.7", client_build_number: bn, native_build_number: 59498, client_event_source: null })).toString("base64");
}
class DiscordApi {
    constructor(token, bn) {
        const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36";
        this.headers = { Authorization: token, "Content-Type": "application/json", Accept: "*/*", "Accept-Language": "en-US", "User-Agent": ua, "X-Super-Properties": makeSuperProperties(bn), "X-Discord-Locale": "en-US", Origin: "https://discord.com", Referer: "https://discord.com/channels/@me" };
    }
    async get(p) { const c = new AbortController(); const t = setTimeout(() => c.abort(), REQUEST_TIMEOUT); try { return await fetch(`${apiBase}${p}`, { headers: this.headers, signal: c.signal }); } finally { clearTimeout(t); } }
    async post(p, d = null) { const c = new AbortController(); const t = setTimeout(() => c.abort(), REQUEST_TIMEOUT); try { return await fetch(`${apiBase}${p}`, { method: "POST", headers: this.headers, body: d ? JSON.stringify(d) : null, signal: c.signal }); } finally { clearTimeout(t); } }
    async validateToken() { try { const r = await this.get("/users/@me"); return r.status === 200 ? await r.json() : null; } catch { return null; } }
}
const getVal = (d, ...k) => { if (!d) return null; for (const x of k) if (x in d) return d[x]; return null; };
const getTaskConfig = q => getVal(q.config || {}, "taskConfig", "task_config", "taskConfigV2", "task_config_v2");
const getQuestName = q => { const m = (q.config || {}).messages || {}; return (getVal(m, "questName", "quest_name") || getVal(m, "gameTitle", "game_title") || q.config?.application?.name || `Quest#${q.id || '?'}`).trim(); };
const getQuestReward = q => { const m = (q.config || {}).messages || {}; const r = getVal(m, "rewardName", "reward_name"); if (r) return r.trim(); const rc = getVal(q.config || {}, "rewards_config", "rewardsConfig") || {}; const rs = rc.rewards || q.config?.rewards || []; const names = rs.map(x => getVal(x.messages || {}, "name", "name_with_article", "nameWithArticle") || getVal(x, "name", "title") || "").filter(Boolean); return names.length ? names.join(" + ") : "Vật phẩm trong game"; };
const getExpiresAt = q => getVal(q.config || {}, "expiresAt", "expires_at");
const getUserStatus = q => { const u = getVal(q, "userStatus", "user_status"); return (u && typeof u === "object") ? u : {}; };
const isCompletable = q => { const e = getExpiresAt(q); if (e && new Date(e) <= new Date()) return false; const tc = getTaskConfig(q); return !!(tc && tc.tasks && supportedTasks.some(t => tc.tasks[t] !== undefined)); };
const isEnrolled = q => !!getVal(getUserStatus(q), "enrolledAt", "enrolled_at");
const isCompleted = q => !!getVal(getUserStatus(q), "completedAt", "completed_at");
const getTaskType = q => { const tc = getTaskConfig(q); if (!tc || !tc.tasks) return null; for (const t of supportedTasks) if (tc.tasks[t] !== undefined) return t; return null; };
const getSecondsNeeded = q => { const tc = getTaskConfig(q); const t = getTaskType(q); return (tc && t) ? (tc.tasks[t].target || 0) : 0; };
const getSecondsDone = q => { const t = getTaskType(q); if (!t) return 0; const p = getUserStatus(q).progress || {}; return p[t] ? (p[t].value || 0) : 0; };

class QuestAutocompleter {
    constructor(api, userId, client, sessionId, parentSessionId = null) {
        this.api = api; this.userId = userId; this.client = client; this.sessionId = sessionId; this.parentSessionId = parentSessionId || sessionId;
        this.completedQuestIds = new Set(); this.sessionCompleted = 0; this.stopRequested = false; this.quests = []; this.onUpdate = null; this._isActive = true;
    }
    isStopped() { return !this._isActive || stopFlagsSession.get(this.parentSessionId) === true || stopFlagsSession.get(this.sessionId) === true || this.stopRequested; }
    async fetchQuests() { if (this.isStopped()) return []; try { const res = await this.api.get("/quests/@me"); if (res.status === 200) { const data = await res.json(); return data?.quests || (Array.isArray(data) ? data : []); } if (res.status === 429) { const b = await res.json(); await sleep((b.retry_after || 10) * 1000); return this.fetchQuests(); } return []; } catch { return []; } }
    async enrollQuest(quest) { const qid = quest.id; for (let a = 1; a <= 3; a++) { if (this.isStopped()) return false; try { const res = await this.api.post(`/quests/${qid}/enroll`, { location: 11, is_targeted: false, metadata_raw: null, metadata_sealed: null, traffic_metadata_raw: quest.traffic_metadata_raw || null, traffic_metadata_sealed: quest.traffic_metadata_sealed || null }); if ([200, 201, 204].includes(res.status)) return true; if (res.status === 429) { const b = await res.json(); await sleep(((b.retry_after || 5) * 1000) + 1000); continue; } } catch {} await sleep(3000 * a); } return false; }
    async autoAcceptQuests(quests) { if (!autoAccept || this.isStopped()) return quests; const un = quests.filter(q => !isEnrolled(q) && !isCompleted(q) && isCompletable(q)); if (!un.length) return quests; const ids = new Set(); for (const q of un) { if (this.isStopped()) break; if (await this.enrollQuest(q)) ids.add(q.id); await sleep(2000 + Math.random() * 2000); } const up = await this.fetchQuests(); const st = up.filter(q => ids.has(q.id) && !isEnrolled(q) && !isCompleted(q)); if (st.length) { for (const q of st) { if (this.isStopped()) break; await this.enrollQuest(q); await sleep(3000); } return this.fetchQuests(); } return up; }
    async claimReward(quest) { const qid = quest.id; await sleep(8000); for (let a = 1; a <= 5; a++) { try { const chk = await this.api.get(`/quests/${qid}`); if (chk.status === 200) { const qd = await chk.json(); if (!isCompleted(qd)) { await sleep(5000); continue; } } const res = await this.api.post(`/quests/${qid}/claim-reward`, {}); if (res.status === 200) return true; if (res.status === 429) { const b = await res.json(); await sleep((b.retry_after || 5) * 1000); continue; } } catch {} await sleep(5000); } return false; }
    updateQuestProgress(qid, done) { const q = this.quests.find(x => x.id === qid); if (q) q.done = Math.min(q.needed || 0, done); }
    markQuestDone(qid) { const q = this.quests.find(x => x.id === qid); if (q) q.done = q.needed || 0; }
    async completeVideo(quest) { const qid = quest.id, need = Math.max(0, getSecondsNeeded(quest) || 0); let done = Math.min(need, getSecondsDone(quest) || 0); while (done < need) { if (this.isStopped()) return; try { const res = await this.api.post(`/quests/${qid}/video-progress`, { timestamp: done + (PROGRESS_INTERVAL / 1000) + Math.random() * 0.5 }); if (res.status === 200) { const b = await res.json(), tt = getTaskType(quest); if (b.progress?.[tt]?.value != null) done = Math.min(need, b.progress[tt].value); this.updateQuestProgress(qid, done); if (b.completed_at || done >= need) { await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.(); return; } } else if (res.status === 429) { const b = await res.json(); await sleep(((b.retry_after || 5) * 1000) + 1000); continue; } } catch {} await sleep(PROGRESS_INTERVAL); this.onUpdate?.(); } try { await this.api.post(`/quests/${qid}/video-progress`, { timestamp: need }); } catch {} await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.(); }
    async completeHeartbeat(quest) { const qid = quest.id, tt = getTaskType(quest), need = Math.max(0, getSecondsNeeded(quest) || 0); let done = Math.min(need, getSecondsDone(quest) || 0); const key = tt.includes("STREAM") ? `call:0:${Math.floor(Math.random() * 29000) + 1000}` : "call:0:1"; while (done < need) { if (this.isStopped()) return; try { const res = await this.api.post(`/quests/${qid}/heartbeat`, { stream_key: key, terminal: false }); if (res.status === 200) { const b = await res.json(); if (b.progress?.[tt]?.value != null) done = Math.min(need, b.progress[tt].value); this.updateQuestProgress(qid, done); if (b.completed_at || done >= need) { await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.(); return; } } else if (res.status === 429) { const b = await res.json(); await sleep(((b.retry_after || 10) * 1000) + 1000); continue; } } catch {} await sleep(PROGRESS_INTERVAL); this.onUpdate?.(); } try { await this.api.post(`/quests/${qid}/heartbeat`, { stream_key: key, terminal: true }); } catch {} await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.(); }
    async processQuest(q) { const id = q.id, tt = getTaskType(q); if (!tt || this.completedQuestIds.has(id) || this.isStopped()) return; if (["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE"].includes(tt)) await this.completeVideo(q); else await this.completeHeartbeat(q); this.completedQuestIds.add(id); }
    async processAllQuests() { if (this.isStopped()) return; let qs = await this.fetchQuests(); if (!qs.length) { this.quests = []; this.onUpdate?.(); this._isActive = false; return; } qs = await this.autoAcceptQuests(qs); const act = qs.filter(q => isEnrolled(q) && !isCompleted(q) && isCompletable(q) && !this.completedQuestIds.has(q.id)); if (!act.length) { this.quests = []; this.onUpdate?.(); this._isActive = false; return; } this.quests = act.map(q => ({ id: q.id, name: escapeMarkdown(getQuestName(q)), reward: escapeMarkdown(getQuestReward(q)), type: getTaskType(q), needed: getSecondsNeeded(q) || 0, done: getSecondsDone(q) || 0, status: 'running' })); this.onUpdate?.(); if (CONCURRENT_QUESTS) await Promise.all(act.map(q => this.processQuest(q))); else for (const q of act) { if (this.isStopped()) break; await this.processQuest(q); await sleep(2000); } this._isActive = false; this.onUpdate?.(); }
}

// ============================================================
// SCIENCE SPOOFER (BAGEGE)
// ============================================================
const SCIENCE_GAMES_FILE = path.join(__dirname, "data", "games.json");
const SCIENCE_ME_URL = "https://discord.com/api/v9/users/@me?with_analytics_token=true";
const SCIENCE_URL = "https://discord.com/api/v9/science";
const SCIENCE_PROPERTIES_URL = "https://cordapi.dolfi.es/api/v2/properties/windows";
const SCIENCE_GAMES_CDN_URL = "https://cdn.discordapp.com/detectables/games.json";
const SCIENCE_BATCH_SIZE = 100, SCIENCE_BATCH_DELAY = 300;
const SCIENCE_CLIENT_VERSION = "1.0.9253", SCIENCE_CLIENT_BUILD_NUMBER = 594031, SCIENCE_NATIVE_BUILD_NUMBER = 88414, SCIENCE_OS_VERSION = "10.0.26200";
const SCIENCE_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9253 Chrome/148.0.7778.280 Electron/42.7.1 Safari/537.36";

function scienceLocalProps() {
    return { os: "Windows", browser: "Discord Client", release_channel: "stable", client_version: SCIENCE_CLIENT_VERSION, os_version: SCIENCE_OS_VERSION, os_arch: "x64", app_arch: "x64", system_locale: "tr-TR", has_client_mods: false, browser_user_agent: SCIENCE_USER_AGENT, browser_version: "42.7.1", os_sdk_version: "26200", client_build_number: SCIENCE_CLIENT_BUILD_NUMBER, native_build_number: SCIENCE_NATIVE_BUILD_NUMBER, client_event_source: null, client_app_state: "focused" };
}
async function buildScienceSuperProps(sig, hb) {
    let props;
    try {
        const c = new AbortController(); const t = setTimeout(() => c.abort(), 10000);
        const res = await fetch(SCIENCE_PROPERTIES_URL, { method: "POST", headers: { "content-type": "application/json", "user-agent": SCIENCE_USER_AGENT }, body: "{}", signal: c.signal });
        clearTimeout(t); props = (await res.json()).properties;
    } catch { props = scienceLocalProps(); }
    props.client_launch_id = crypto.randomUUID(); props.launch_signature = sig; props.client_heartbeat_session_id = hb;
    return Buffer.from(JSON.stringify(props)).toString("base64");
}
async function scienceReadAnalyticsToken(token) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), 15000);
    let res;
    try { res = await fetch(SCIENCE_ME_URL, { headers: { authorization: token, "user-agent": SCIENCE_USER_AGENT }, signal: c.signal }); } finally { clearTimeout(t); }
    if (!res.ok) throw new Error(`Token bị từ chối (${res.status}).`);
    const d = await res.json();
    if (!d.analytics_token) throw new Error("Không tìm thấy analytics_token.");
    return { analyticsToken: d.analytics_token, user: d };
}
async function loadScienceGames() {
    let raw = "";
    if (fs.existsSync(SCIENCE_GAMES_FILE)) raw = fs.readFileSync(SCIENCE_GAMES_FILE, "utf8");
    else {
        try {
            const c = new AbortController(); const t = setTimeout(() => c.abort(), 30000);
            const res = await fetch(SCIENCE_GAMES_CDN_URL, { headers: { "User-Agent": "Mozilla/5.0" }, signal: c.signal });
            raw = await res.text(); clearTimeout(t);
            fs.mkdirSync(path.dirname(SCIENCE_GAMES_FILE), { recursive: true });
            fs.writeFileSync(SCIENCE_GAMES_FILE, raw, "utf8");
        } catch { return []; }
    }
    const data = JSON.parse(raw), games = [], seen = new Set();
    for (const e of data) {
        const gid = String(e.id || "");
        if (!/^\d+$/.test(gid) || seen.has(gid)) continue;
        const exe = (e.executables || []).find(x => x.os === "win32" && x.name);
        if (!exe) continue;
        seen.add(gid); games.push({ id: gid, name: e.name || "Unknown", exe: exe.name });
    }
    return games;
}
class ScienceClient {
    constructor(token, cookie, fingerprint, analyticsToken, session) {
        this.token = token; this.cookie = cookie; this.fingerprint = fingerprint; this.analyticsToken = analyticsToken; this.session = session; this._seq = 0;
    }
    nextSeq() { return ++this._seq; }
    buildLaunch(game) {
        const now = Date.now();
        const props = { client_track_timestamp: now, client_heartbeat_session_id: this.session.heartbeat_session, event_sequence_number: this.nextSeq(), game: game.name, game_id: game.id, verified: true, elevated: false, is_launcher: false, game_platform: "desktop", detection_method: "verified_game", is_overlay_enabled: false, is_overlay_game_enabled: true, is_overlay_game_source: "OOP_DEFAULT_DATABASE", fullscreen_type: "UNKNOWN", hardware_display_count: 1, overlay_method: "Disabled", activity_status_enabled: true, activity_status_shared_guilds: [], current_user_status: "online", game_detection_enabled: true, executable_path: game.exe, voice_channel_id: null, voice_channel_type: null, voice_channel_bitrate: null, voice_channel_guild_id: null, hidden_by_distributor: false, game_metadata: null, executable_fingerprint: this.fingerprint, client_performance_cpu: null, client_performance_memory: null, cpu_core_count: null, accessibility_features: 0, rendered_locale: "tr-TR", launch_signature: this.session.launch_signature, client_rtc_state: null, client_app_state: "focused", client_send_timestamp: now };
        if (!this.fingerprint) delete props.executable_fingerprint;
        return { type: "launch_game", properties: props };
    }
    buildHeartbeat(game, durMs, sid, init, fin, ts = null) {
        ts = ts ?? Date.now();
        return { type: "running_game_heartbeat", properties: { client_track_timestamp: ts, client_heartbeat_session_id: this.session.heartbeat_session, event_sequence_number: this.nextSeq(), game_id: game.id, game_name: game.name, game_metadata: null, game_executable: game.exe, game_detection_enabled: true, initial_heartbeat: init, final_heartbeat: fin, game_session_id: sid, duration_tracked_ms: durMs, rtc_connection_id: null, media_session_id: null, launch_signature: this.session.launch_signature, client_app_state: "focused", client_send_timestamp: ts } };
    }
    buildSession(game, durMs) {
        const sid = crypto.randomUUID(), now = Date.now(), start = Math.max(0, now - durMs);
        return [this.buildHeartbeat(game, 0, sid, true, false, start), this.buildLaunch(game), this.buildHeartbeat(game, durMs, sid, false, true, now)];
    }
    async post(events) {
        const headers = { accept: "*/*", "accept-language": "tr-TR", authorization: this.token, "content-type": "application/json", cookie: this.cookie, origin: "https://discord.com", referer: "https://discord.com/channels/@me", "user-agent": SCIENCE_USER_AGENT, "x-debug-options": "bugReporterEnabled", "x-discord-locale": "tr-TR", "x-discord-timezone": "Europe/Istanbul", "x-super-properties": this.session.super_props };
        const c = new AbortController(); const t = setTimeout(() => c.abort(), 15000);
        try { const r = await fetch(SCIENCE_URL, { method: "POST", headers, body: JSON.stringify({ token: this.analyticsToken, events }), signal: c.signal }); return r.status; } catch { return 0; } finally { clearTimeout(t); }
    }
}
class ScienceSpoofer {
    constructor(c) { this.client = c; }
    async run(games, buildFn, onProg) {
        let sentOk = 0, reqNo = 0;
        for (let i = 0; i < games.length; i += SCIENCE_BATCH_SIZE) {
            reqNo++; const chunk = games.slice(i, i + SCIENCE_BATCH_SIZE), events = [];
            for (const g of chunk) events.push(...buildFn(g));
            const st = await this.client.post(events);
            if (st === 204) sentOk += chunk.length;
            else if (st === 401 || st === 403) { onProg?.({ reqNo, sentOk, total: games.length, status: st, aborted: true }); return sentOk; }
            onProg?.({ reqNo, sentOk, total: games.length, status: st, aborted: false });
            await sleep(SCIENCE_BATCH_DELAY + Math.floor(Math.random() * 1000) + 500);
        }
        return sentOk;
    }
}
async function runLiveIdle(scienceClient, game, totalHours, statusMsg, username) {
    const sid = crypto.randomUUID(), startTime = Date.now(), targetMs = totalHours * 3600 * 1000;
    const initSt = await scienceClient.post([scienceClient.buildHeartbeat(game, 0, sid, true, false, startTime), scienceClient.buildLaunch(game)]);
    if (initSt !== 204) { await statusMsg(`❌ Lỗi khởi tạo Live Idle [${initSt}]. Kiểm tra Cookie/Token/Fingerprint.`); return false; }
    await statusMsg(`⚔️ **${escapeMarkdown(username)}** đang chạy Live Idle (1x) cho **${game.name}** · Mục tiêu: ${totalHours}h`);
    let lastUpd = Date.now();
    while (true) {
        await sleep(60000);
        const now = Date.now(), elapsed = now - startTime;
        if (elapsed >= targetMs) {
            await scienceClient.post([scienceClient.buildHeartbeat(game, targetMs, sid, false, true, now)]);
            await statusMsg(`✅ **${escapeMarkdown(username)}** hoàn tất ${totalHours}h Live Idle cho **${game.name}**. Chờ 24–48h để đồng bộ cây kiếm.`);
            return true;
        }
        const st = await scienceClient.post([scienceClient.buildHeartbeat(game, elapsed, sid, false, false, now)]);
        if (st === 401 || st === 403) { await statusMsg(`❌ [${st}] Cookie hết hạn / Cloudflare chặn. Dừng Live Idle.`); return false; }
        if (now - lastUpd >= 300000) { lastUpd = now; console.log(chalk.cyan(`[LiveIdle] ${username} | ${game.name} | ${(elapsed / 3600000).toFixed(2)}h / ${totalHours}h`)); }
    }
}

// ============================================================
// SPAM FEATURE
// ============================================================
const SPAM_USER_AGENTS = ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"];
function buildSpamHeaders(token, channelId = null) {
    const ua = SPAM_USER_AGENTS[Math.floor(Math.random() * SPAM_USER_AGENTS.length)], locale = "en-US";
    const sp = Buffer.from(JSON.stringify({ os: ua.includes("Mac") ? "Mac OS X" : "Windows", browser: "Chrome", device: "", system_locale: locale, browser_user_agent: ua, browser_version: ua.match(/Chrome\/([\d.]+)/)[1], os_version: "10", referrer: "https://discord.com/", referring_domain: "discord.com", release_channel: "stable", client_build_number: 295000, client_event_source: null })).toString("base64");
    return { Accept: "*/*", "Accept-Language": locale, Authorization: token, "Content-Type": "application/json", "User-Agent": ua, "X-Super-Properties": sp, Origin: "https://discord.com", Referer: channelId ? `https://discord.com/channels/@me/${channelId}` : "https://discord.com/channels/@me", "X-Discord-Locale": locale };
}
async function checkSpamToken(token) {
    try {
        const r = await fetch("https://discord.com/api/v10/users/@me", { headers: buildSpamHeaders(token) });
        if (r.status === 200) { const d = await r.json(); return { ok: true, display: d.global_name || d.username || "Unknown", data: d }; }
        return { ok: false, display: `Lỗi ${r.status}`, data: {} };
    } catch (e) { return { ok: false, display: e.message.slice(0, 20), data: {} }; }
}
async function spamLoop(token, channelId, messages, tags, dMin, dMax, stopFlag, idxRef) {
    while (!stopFlag.stop) {
        const msgBase = messages[idxRef.v]; idxRef.v = (idxRef.v + 1) % messages.length;
        const msg = (tags?.length ? `# ${tags.join(" ")} ${msgBase}` : msgBase) + (Math.floor(Math.random() * 3) === 0 ? "\u200B" : "");
        const nonce = String(((Date.now() - 1420070400000) << 22) + Math.floor(Math.random() * 0x3FFFFF));
        try {
            const r = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, { method: "POST", headers: buildSpamHeaders(token, channelId), body: JSON.stringify({ content: msg, nonce, tts: false }) });
            if (r.status === 200) await sleep((dMin + Math.random() * (dMax - dMin)) * 1000);
            else if (r.status === 429) { const b = await r.json(); await sleep((b.retry_after || dMin) * 1000); }
            else if (r.status === 401 || r.status === 404) stopFlag.stop = true;
            else await sleep(5000);
        } catch { await sleep(5000); }
    }
}
async function startSpam(userId, guildId, channelId, messages, tokens, dMin, dMax, tags = []) {
    const valid = [];
    for (const t of tokens) { const c = await checkSpamToken(t); if (c.ok) valid.push(t); }
    if (!valid.length) return { success: false, message: "Không có token hợp lệ!" };
    const stopFlag = { stop: false }, idxRef = { v: 0 };
    spamSessions.set(`${userId}_${channelId}_${Date.now()}`, { userId, channelId, stopFlag, tokens: valid });
    for (const t of valid) spamLoop(t, channelId, messages, tags, dMin, dMax, stopFlag, idxRef).catch(() => {});
    return { success: true, message: `Spam đang chạy với ${valid.length} token.` };
}
function stopSpam(userId, channelId) { let ok = false; for (const [k, s] of spamSessions.entries()) { if (s.userId === userId && (!channelId || s.channelId === channelId)) { s.stopFlag.stop = true; spamSessions.delete(k); ok = true; } } return ok; }
function stopAllSpam(userId) { let c = 0; for (const [k, s] of spamSessions.entries()) { if (s.userId === userId) { s.stopFlag.stop = true; spamSessions.delete(k); c++; } } return c; }

// ============================================================
// COMMANDS
// ============================================================
const commands = [
    new SlashCommandBuilder().setName('afk').setDescription('Bảng điều khiển treo voice'),
    new SlashCommandBuilder().setName('getorb').setDescription('Menu farm nhiệm vụ Orb Quest'),
    new SlashCommandBuilder().setName('tokeninfo').setDescription('Xem thông tin tài khoản từ token'),
    new SlashCommandBuilder().setName('status').setDescription('Xem trạng thái quest của token'),
    new SlashCommandBuilder().setName('hyper').setDescription('Lên HypeSquad'),
    new SlashCommandBuilder().setName('sword').setDescription('Treo voice + Spotify + Game (dùng user token)'),
    new SlashCommandBuilder().setName('help').setDescription('Hướng dẫn sử dụng bot'),
    new SlashCommandBuilder().setName('imagelink').setDescription('Đăng tin kèm ảnh')
        .addStringOption(o => o.setName('link').setDescription('URL ảnh').setRequired(true))
        .addStringOption(o => o.setName('noi_dung').setDescription('Nội dung').setRequired(true))
        .addStringOption(o => o.setName('id_kênh').setDescription('ID kênh').setRequired(true)),
    new SlashCommandBuilder().setName('spam').setDescription('Spam bằng user token'),
    new SlashCommandBuilder().setName('nhay').setDescription('Spam nhiều tin + tag')
        .addStringOption(o => o.setName('tokens').setDescription('Tokens').setRequired(true))
        .addStringOption(o => o.setName('channel_id').setDescription('Channel ID').setRequired(true))
        .addNumberOption(o => o.setName('delay_min').setDescription('Delay min').setMinValue(1).setRequired(true))
        .addNumberOption(o => o.setName('delay_max').setDescription('Delay max').setMinValue(1).setRequired(true))
        .addStringOption(o => o.setName('tags').setDescription('ID tag').setRequired(false)),
    new SlashCommandBuilder().setName('stop').setDescription('Dừng spam').addStringOption(o => o.setName('channel_id').setDescription('ID kênh').setRequired(false)),
    new SlashCommandBuilder().setName('dung').setDescription('Dừng spam (alias /stop)').addStringOption(o => o.setName('channel_id').setDescription('ID kênh').setRequired(false)),
    new SlashCommandBuilder().setName('bagege').setDescription('Farm giờ chơi (cây kiếm) & game count (máy chơi game)')
        .addStringOption(o => o.setName('mode').setDescription('Chế độ').addChoices(
            { name: 'Cả hai (Live Idle + Game Count)', value: 'both' },
            { name: 'Cây kiếm (Live Idle 1x)', value: 'hours' },
            { name: 'Máy chơi game (Game Count)', value: 'count' }
        ))
        .addNumberOption(o => o.setName('hours').setDescription('Số giờ Live Idle thực tế (mặc định 5)').setMinValue(0.1).setMaxValue(24))
        .addIntegerOption(o => o.setName('loops').setDescription('Số vòng (mặc định 1)').setMinValue(1).setMaxValue(5)),
    new SlashCommandBuilder().setName('streamfarm').setDescription('Treo Go Live lấy huy hiệu Stream (cần watcher)')
        .addStringOption(o => o.setName('guild_id').setDescription('Guild ID').setRequired(true))
        .addStringOption(o => o.setName('channel_id').setDescription('Voice Channel ID').setRequired(true))
        .addNumberOption(o => o.setName('hours').setDescription('Số giờ muốn treo (0 = chạy mãi)').setMinValue(0).setRequired(true)),
];

// ============================================================
// READY
// ============================================================
client.once(Events.ClientReady, async () => {
    console.log(chalk.green(`✅ Bot logged in as: ${client.user.tag}`));
    client.user.setPresence({ activities: [{ name: 'owner : <@1331884673718288413>', type: ActivityType.Playing }], status: 'idle' });
    const rest = new REST({ version: '10' }).setToken(BOT_TOKEN);
    try { await rest.put(Routes.applicationCommands(client.user.id), { body: commands }); console.log('Slash commands registered.'); } catch (e) { console.error(e); }
});

// ============================================================
// INTERACTION HANDLER
// ============================================================
client.on(Events.InteractionCreate, async interaction => {
    try {
        if (interaction.isChatInputCommand()) {
            const cmd = interaction.commandName;
            if (cmd === 'help') {
                const embed = new EmbedBuilder().setTitle('Hướng dẫn sử dụng bot').setColor(0x5865F2).setDescription([
                    '**`/afk`** – Treo voice', '**`/getorb`** – Farm Orb Quest', '**`/tokeninfo`** – Thông tin token',
                    '**`/status`** – Trạng thái quest', '**`/hyper`** – HypeSquad', '**`/sword`** – Voice + Spotify + Game',
                    '**`/imagelink`** – Đăng tin kèm ảnh', '**`/spam`** – Spam user token', '**`/nhay`** – Spam nhiều tin + tag',
                    '**`/bagege`** – Farm cây kiếm (Live Idle) & máy chơi game (Game Count)',
                    '**`/streamfarm`** – Treo Go Live lấy huy hiệu Stream', '**`/stop`** / **`/dung`** – Dừng spam', '**`/help`** – Hướng dẫn'
                ].join('\n'));
                const m = await interaction.reply({ embeds: [embed] });
                setTimeout(() => m.delete().catch(() => {}), 180000);
                return;
            }
            if (cmd === 'imagelink') {
                const imageUrl = interaction.options.getString('link'), messageContent = interaction.options.getString('noi_dung'), channelId = interaction.options.getString('id_kênh');
                const targetChannel = interaction.guild.channels.cache.get(channelId);
                if (!targetChannel) return interaction.reply({ content: `❌ Không tìm thấy kênh ${channelId}.`, ephemeral: true });
                await interaction.deferReply({ ephemeral: true });
                try { await targetChannel.send({ content: messageContent, files: [new AttachmentBuilder(imageUrl)], allowedMentions: { parse: ['everyone', 'roles'] } }); await interaction.editReply('✅ Đã đăng tin!'); }
                catch (e) { await interaction.editReply(`❌ Lỗi: ${e.message}`); }
                return;
            }
            if (cmd === 'spam') {
                const modal = new ModalBuilder().setCustomId('spamModal').setTitle('Spam một tin nhắn').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('tokens').setLabel('Tokens (mỗi dòng 1 token)').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('delay_min').setLabel('Delay min (giây)').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('delay_max').setLabel('Delay max (giây)').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('message').setLabel('Nội dung').setStyle(TextInputStyle.Paragraph).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'nhay') {
                const tokenRaw = interaction.options.getString('tokens'), channelId = interaction.options.getString('channel_id'), delayMin = interaction.options.getNumber('delay_min'), delayMax = interaction.options.getNumber('delay_max'), tagsRaw = interaction.options.getString('tags') || '';
                const tokens = tokenRaw.split(/[\n,]+/).map(t => t.trim()).filter(Boolean);
                if (!tokens.length) return interaction.reply({ content: '❌ Chưa nhập token!', ephemeral: true });
                const tags = tagsRaw.split(/[\n,]+/).map(t => t.trim()).filter(Boolean).map(id => `<@${id}>`);
                pendingNhayData.set(interaction.user.id, { tokens, channelId, delayMin, delayMax, tags, guildId: interaction.guild?.id || null });
                const modal = new ModalBuilder().setCustomId('nhayModal').setTitle('Nhập nội dung spam').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('messages').setLabel('Nội dung (mỗi dòng 1 tin)').setStyle(TextInputStyle.Paragraph).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'stop' || cmd === 'dung') {
                const ch = interaction.options.getString('channel_id'), uid = interaction.user.id;
                if (ch?.trim()) { const ok = stopSpam(uid, ch.trim()); await interaction.reply({ content: ok ? `⏹ Đã dừng spam ở kênh ${ch}` : 'Không có phiên spam nào.', ephemeral: true }); }
                else { const c = stopAllSpam(uid); await interaction.reply({ content: c ? `⏹ Đã dừng ${c} phiên spam.` : 'Không có phiên spam nào.', ephemeral: true }); }
                return;
            }
            if (cmd === 'afk') {
                const embed = new EmbedBuilder().setTitle('⚡ BẢNG ĐIỀU KHIỂN CÁ NHÂN ⚡').setColor(0x5865F2).setDescription('Quản lý treo voice bằng bot hoặc user token.');
                const row1 = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('treo_bot').setLabel('🤖 Treo Bằng Bot').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId('stop_bot').setLabel('🛑 Dừng Treo Bot').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId('add_user_tokens').setLabel('➕ Add Tokens User').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId('add_bot_token').setLabel('🤖 Thêm Bot Token').setStyle(ButtonStyle.Primary)
                );
                const row2 = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('history_view').setLabel('📜 Lịch sử').setStyle(ButtonStyle.Secondary), new ButtonBuilder().setCustomId('stop_my_tokens').setLabel('🛑 Dừng Tokens Của Tôi').setStyle(ButtonStyle.Secondary));
                await interaction.reply({ embeds: [embed], components: [row1, row2] }); return;
            }
            if (cmd === 'getorb' || cmd === 'tokeninfo' || cmd === 'status') {
                const titles = { getorb: 'Nhập Token Discord', tokeninfo: 'Kiểm tra Token', status: 'Xem Quest của Token' };
                const modal = new ModalBuilder().setCustomId(`${cmd}Modal`).setTitle(titles[cmd]).addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('tokenInput').setLabel('Token').setStyle(cmd === 'getorb' ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'hyper') {
                const embed = new EmbedBuilder().setTitle('Chọn Huy Hiệu HypeSquad').setDescription('Nhấn nút và dán User Token để đổi huy hiệu').setColor(0x5865F2);
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('hype_1').setLabel('Bravery').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId('hype_2').setLabel('Brilliance').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId('hype_3').setLabel('Balance').setStyle(ButtonStyle.Success)
                );
                await interaction.reply({ embeds: [embed], components: [row] }); return;
            }
            if (cmd === 'sword') {
                const modal = new ModalBuilder().setCustomId('sword_modal').setTitle('Treo Voice + Spotify').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('token').setLabel('User Token').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('guild_id').setLabel('Guild ID').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID (Voice)').setStyle(TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'bagege') {
                const mode = interaction.options.getString('mode') || 'both', hours = interaction.options.getNumber('hours') || 5, loops = interaction.options.getInteger('loops') || 1;
                pendingBagegeData.set(interaction.user.id, { mode, hours, loops });
                const modal = new ModalBuilder().setCustomId('bagegeModal').setTitle('Discord Science Spoofer').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('token').setLabel('Discord User Token').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('cookie').setLabel('Cookie (cf_clearance=...; __dcfduid=...)').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('fingerprint').setLabel('Fingerprint (tuỳ chọn)').setStyle(TextInputStyle.Short).setRequired(false)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('game_name').setLabel('Tên game Live Idle (tuỳ chọn)').setStyle(TextInputStyle.Short).setRequired(false))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'streamfarm') {
                const guildId = interaction.options.getString('guild_id').trim();
                const channelId = interaction.options.getString('channel_id').trim();
                const hours = interaction.options.getNumber('hours');
                if (!/^\d+$/.test(guildId) || !/^\d+$/.test(channelId)) return interaction.reply({ content: '❌ Guild/Channel ID không hợp lệ!', ephemeral: true });
                pendingStreamData.set(interaction.user.id, { guildId, channelId, hours });

                // ĐÃ SỬA: nhãn <= 45 ký tự
                const modal = new ModalBuilder().setCustomId('streamfarmModal').setTitle('Stream Badge Farmer (Go Live)').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('streamer_token').setLabel('Streamer Token').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('watcher_token').setLabel('Watcher Token (tuỳ chọn)').setStyle(TextInputStyle.Paragraph).setRequired(false))
                );
                await interaction.showModal(modal); return;
            }
        }

        if (interaction.isButton()) {
            const { customId, user } = interaction;
            if (customId === 'stop_bot') { if (botVoiceConnection) { botVoiceConnection.destroy(); botVoiceConnection = null; await interaction.reply('🛑 Đã dừng Bot chính!'); } else await interaction.reply('⚠️ Bot không treo room nào.'); return; }
            if (customId === 'stop_my_tokens') {
                const conns = userConnections.get(user.id) || [];
                if (!conns.length) return interaction.reply({ content: '⚠️ Bạn không có token nào đang treo.', ephemeral: true });
                for (const c of conns) c.cancel();
                userConnections.delete(user.id);
                await interaction.reply('🛑 Đã dừng toàn bộ token của bạn.'); return;
            }
            if (customId.startsWith('stop_token_')) {
                const id = customId.replace('stop_token_', ''), conns = userConnections.get(user.id) || [];
                const idx = conns.findIndex(c => c.id === id);
                if (idx === -1) return interaction.reply({ content: '⚠️ Token đã dừng.', ephemeral: true });
                const c = conns[idx]; c.cancel(); conns.splice(idx, 1);
                await interaction.reply(`🛑 Đã dừng ${c.name || 'token'}.`); return;
            }
            if (customId.startsWith('stop_stream_')) {
                const sid = customId.replace('stop_stream_', '');
                const s = streamSessions.get(sid);
                if (!s) return interaction.reply({ content: '⚠️ Phiên stream đã dừng hoặc không tồn tại.', ephemeral: true });
                s.cancel(); streamSessions.delete(sid);
                await interaction.reply({ content: '🛑 Đã dừng treo Stream!', ephemeral: true }); return;
            }
            if (customId.startsWith('hype_')) {
                const houseId = parseInt(customId.split('_')[1]); hypeHouseMap.set(user.id, houseId);
                const modal = new ModalBuilder().setCustomId('hypeModal').setTitle(`Đổi sang ${['','Bravery','Brilliance','Balance'][houseId]}`).addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('userToken').setLabel('User Token').setStyle(TextInputStyle.Paragraph).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (customId === 'treo_bot' || customId === 'add_user_tokens' || customId === 'add_bot_token') {
                const map = {
                    treo_bot: ['treo_bot_modal', 'Treo Room Bằng Bot', [['guild_id', 'Guild ID'], ['channel_id', 'Channel ID']]],
                    add_user_tokens: ['add_tokens_modal', 'Add Tokens User', [['tokens', 'Tokens (mỗi dòng 1 token)', TextInputStyle.Paragraph], ['guild_id', 'Guild ID'], ['channel_id', 'Channel ID']]],
                    add_bot_token: ['add_bot_modal', 'Thêm Bot Token', [['bot_token', 'Token Bot', TextInputStyle.Paragraph], ['guild_id', 'Guild ID'], ['channel_id', 'Channel ID']]]
                }[customId];
                const modal = new ModalBuilder().setCustomId(map[0]).setTitle(map[1]);
                for (const [id, label, style = TextInputStyle.Short] of map[2]) modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(true)));
                await interaction.showModal(modal); return;
            }
            if (customId === 'history_view') {
                await interaction.deferReply({ ephemeral: true });
                const history = (userHistory.get(user.id) || []).filter(h => h.isActive);
                if (!history.length) return interaction.editReply('📭 Không có token nào đang treo.');
                const desc = history.slice(-20).map((h, i) => `**${i+1}.** ${escapeMarkdown(h.name)} - <#${h.channelId}> 🟢`).join('\n');
                return interaction.editReply({ embeds: [new EmbedBuilder().setTitle('📜 Lịch sử').setDescription(desc).setColor(0x5865F2)] });
            }
        }

        if (interaction.isModalSubmit()) {
            const modalId = interaction.customId;

            if (modalId === 'streamfarmModal') {
                const data = pendingStreamData.get(interaction.user.id);
                if (!data) return interaction.reply({ content: '❌ Phiên đã hết hạn, chạy lại /streamfarm.', ephemeral: true });
                pendingStreamData.delete(interaction.user.id);
                const streamerToken = interaction.fields.getTextInputValue('streamer_token').trim();
                const watcherToken = interaction.fields.getTextInputValue('watcher_token').trim();
                await interaction.deferReply({ ephemeral: true });

                const tempRow = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('stop_stream_temp').setLabel('🛑 Dừng Stream Farm').setStyle(ButtonStyle.Danger));
                const res = await startStreamFarm(interaction.user.id, data.guildId, data.channelId, streamerToken, watcherToken, data.hours, async (text, row) => {
                    try { await interaction.editReply({ content: text, embeds: [], components: row ? [row] : [] }); } catch {}
                }, tempRow);

                if (!res.ok) return interaction.editReply({ content: res.msg });

                const embed = new EmbedBuilder().setTitle('🔴 Stream Badge Farmer Đã Bật').setColor(0xED4245)
                    .addFields(
                        { name: 'Streamer', value: escapeMarkdown(res.streamerName), inline: true },
                        { name: 'Watcher', value: escapeMarkdown(res.watcherName), inline: true },
                        { name: 'Kênh', value: `<#${data.channelId}>`, inline: true },
                        { name: 'Thời gian', value: data.hours > 0 ? `${data.hours} giờ (1x thực tế)` : 'Chạy liên tục đến khi dừng', inline: false }
                    ).setFooter({ text: 'Nhớ bật Use data to personalize trong Data & Privacy!' });

                const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`stop_stream_${res.sessionId}`).setLabel('🛑 Dừng Stream Farm').setStyle(ButtonStyle.Danger));
                await interaction.editReply({ content: null, embeds: [embed], components: [row] });
                return;
            }

            if (modalId === 'bagegeModal') {
                const p = pendingBagegeData.get(interaction.user.id);
                if (!p) return interaction.reply({ content: '❌ Phiên đã hết hạn, chạy lại /bagege.', ephemeral: true });
                pendingBagegeData.delete(interaction.user.id);
                const token = interaction.fields.getTextInputValue('token').trim();
                const cookie = interaction.fields.getTextInputValue('cookie').trim();
                const fingerprint = interaction.fields.getTextInputValue('fingerprint').trim();
                const gameName = interaction.fields.getTextInputValue('game_name').trim();
                if (!token || !cookie) return interaction.reply({ content: '❌ Thiếu Token hoặc Cookie!', ephemeral: true });
                await interaction.deferReply({ ephemeral: true });
                const statusMsg = async t => { try { await interaction.editReply({ content: t }); } catch {} };
                await statusMsg('⏳ Đang xác thực token...');
                let analyticsToken, userData;
                try { const r = await scienceReadAnalyticsToken(token); analyticsToken = r.analyticsToken; userData = r.user; }
                catch (e) { return interaction.editReply({ content: `❌ ${e.message}` }); }
                const username = userData.global_name || userData.username || 'Unknown';
                const games = (await loadScienceGames()).slice(0, 10000);
                if (!games.length) return interaction.editReply({ content: '❌ Không tải được danh sách game.' });
                const hb = crypto.randomUUID(), sig = crypto.randomUUID(), sp = await buildScienceSuperProps(sig, hb);
                const sci = new ScienceClient(token, cookie, fingerprint, analyticsToken, { heartbeat_session: hb, launch_signature: sig, super_props: sp });
                const spoofer = new ScienceSpoofer(sci);
                let loopI = 0;
                while (true) {
                    loopI++;
                    const doHours = p.mode === 'both' || p.mode === 'hours', doCount = p.mode === 'both' || p.mode === 'count';
                    if (doHours) {
                        if (!fingerprint) { await statusMsg('❌ **Thiếu Fingerprint!** Discord đã vá cộng giờ ảo. Cần Fingerprint thật để lên cây kiếm (Game Time).'); return; }
                        let targetGame = games[0];
                        if (gameName) {
                            const exeName = gameName.toLowerCase().endsWith('.exe') ? gameName : `${gameName}.exe`;
                            targetGame = { id: "356875221078245376", name: gameName, exe: exeName };
                        }
                        await statusMsg(`⚔️ [Vòng ${loopI}/${p.loops}] Bắt đầu Live Idle 1x cho **${targetGame.name}** trong **${p.hours}h**...`);
                        const ok = await runLiveIdle(sci, targetGame, p.hours, statusMsg, username);
                        if (!ok) return;
                    }
                    if (doCount) {
                        await statusMsg(`🎮 [Vòng ${loopI}/${p.loops}] Đang farm Game Count (1 phút/game)...`);
                        const okCount = await spoofer.run(games, g => sci.buildSession(g, 60000), async ({ reqNo, sentOk, total, status, aborted }) => {
                            if (status === 401 || status === 403) return;
                            if (aborted || reqNo % 20 === 0 || sentOk === total) await statusMsg(`🎮 [Vòng ${loopI}/${p.loops}] Game Count: ${sentOk}/${total} (Batch ${reqNo})`);
                        });
                        if (okCount < games.length) { await statusMsg(`⚠️ Dừng giữa chừng Game Count: ${okCount}/${games.length}`); return; }
                    }
                    if (loopI >= p.loops) break;
                    await sleep(10000);
                }
                await interaction.editReply({ content: `✅ Hoàn tất /bagege cho **${escapeMarkdown(username)}** (mode: ${p.mode}, loops: ${p.loops}). Chờ 24–48h để Discord đồng bộ badge.` });
                return;
            }

            if (modalId === 'spamModal') {
                const tokens = interaction.fields.getTextInputValue('tokens').split(/[\n,]+/).map(t => t.trim()).filter(Boolean);
                const channelId = interaction.fields.getTextInputValue('channel_id').trim();
                const dMin = parseFloat(interaction.fields.getTextInputValue('delay_min')), dMax = parseFloat(interaction.fields.getTextInputValue('delay_max'));
                const message = interaction.fields.getTextInputValue('message').trim();
                await interaction.deferReply();
                const r = await startSpam(interaction.user.id, interaction.guild?.id || null, channelId, [message], tokens, dMin, dMax);
                await interaction.editReply(r.success ? `✅ ${r.message}` : `❌ ${r.message}`);
                return;
            }
            if (modalId === 'nhayModal') {
                const p = pendingNhayData.get(interaction.user.id);
                if (!p) return interaction.reply({ content: '❌ Phiên hết hạn.', ephemeral: true });
                pendingNhayData.delete(interaction.user.id);
                const msgs = interaction.fields.getTextInputValue('messages').split(/[\n,]+/).map(m => m.trim()).filter(Boolean);
                await interaction.deferReply();
                const r = await startSpam(interaction.user.id, p.guildId, p.channelId, msgs, p.tokens, p.delayMin, p.delayMax, p.tags);
                await interaction.editReply(r.success ? `✅ ${r.message}` : `❌ ${r.message}`);
                return;
            }
            if (modalId === 'sword_modal') {
                const token = interaction.fields.getTextInputValue('token').trim(), guildId = interaction.fields.getTextInputValue('guild_id').trim(), channelId = interaction.fields.getTextInputValue('channel_id').trim();
                await interaction.deferReply({ ephemeral: true });
                const name = await checkUserToken(token, false);
                if (!name) return interaction.editReply('❌ Token không hợp lệ.');
                const uid = interaction.user.id, conn = createVoiceWS(token, name, guildId, channelId, uid, { withSpotify: true, selfStream: true });
                if (!userConnections.has(uid)) userConnections.set(uid, []);
                userConnections.get(uid).push(conn);
                await interaction.editReply(`✅ Đã treo voice + Spotify + Stream ảo cho **${escapeMarkdown(name)}** tại <#${channelId}>.`);
                return;
            }
            if (modalId === 'hypeModal') {
                const houseId = hypeHouseMap.get(interaction.user.id), userToken = interaction.fields.getTextInputValue('userToken').trim();
                await interaction.deferReply({ ephemeral: true });
                try {
                    const res = await fetch('https://discord.com/api/v9/hypesquad/online', { method: 'POST', headers: { Authorization: userToken, 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' }, body: JSON.stringify({ house_id: houseId }) });
                    await interaction.editReply(res.status === 204 ? `✅ Đổi HypeSquad thành công!` : `❌ Thất bại (HTTP ${res.status}).`);
                } catch (e) { await interaction.editReply(`❌ Lỗi: ${e.message}`); }
                return;
            }
            if (modalId === 'treo_bot_modal') {
                const guildId = interaction.fields.getTextInputValue('guild_id').trim(), channelId = interaction.fields.getTextInputValue('channel_id').trim();
                if (botVoiceConnection) return interaction.reply({ content: '⚠️ Bot đang treo room rồi!', ephemeral: true });
                try {
                    const guild = client.guilds.cache.get(guildId);
                    if (!guild) return interaction.reply({ content: '❌ Không tìm thấy Guild ID.', ephemeral: true });
                    const channel = guild.channels.cache.get(channelId);
                    if (!channel || channel.type !== 2) return interaction.reply({ content: '❌ Không tìm thấy Voice Channel hợp lệ.', ephemeral: true });
                    botVoiceConnection = joinVoiceChannel({ channelId, guildId, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true, selfMute: true });
                    await interaction.reply({ embeds: [new EmbedBuilder().setTitle('🚀 Bot Đã Treo Thành Công!').setDescription(`Đang treo tại <#${channelId}>.`).setColor(0x00FF00)] });
                } catch (err) { await interaction.reply({ content: `❌ Lỗi: ${err.message}`, ephemeral: true }); }
                return;
            }
            if (modalId === 'add_tokens_modal' || modalId === 'add_bot_modal') {
                const rawTokens = interaction.fields.getTextInputValue(modalId === 'add_tokens_modal' ? 'tokens' : 'bot_token').split('\n').map(t => t.trim()).filter(Boolean);
                const guildId = interaction.fields.getTextInputValue('guild_id').trim();
                const channelId = interaction.fields.getTextInputValue('channel_id').trim();
                await interaction.deferReply({ ephemeral: true });
                let added = 0;
                for (const tk of rawTokens) {
                    const name = await checkUserToken(tk, modalId === 'add_bot_modal');
                    if (!name) continue;
                    const conn = createVoiceWS(tk, name, guildId, channelId, interaction.user.id, { watcher: true });
                    if (!userConnections.has(interaction.user.id)) userConnections.set(interaction.user.id, []);
                    userConnections.get(interaction.user.id).push(conn);
                    if (!userHistory.has(interaction.user.id)) userHistory.set(interaction.user.id, []);
                    userHistory.get(interaction.user.id).push({ id: conn.id, name, guildId, channelId, isActive: true });
                    added++;
                }
                await interaction.editReply(added ? `✅ Đã thêm ${added} token vào <#${channelId}>.` : '❌ Không có token hợp lệ.');
                return;
            }
            if (modalId === 'getorbModal' || modalId === 'tokeninfoModal' || modalId === 'statusModal') {
                const token = interaction.fields.getTextInputValue('tokenInput').trim();
                await interaction.deferReply({ ephemeral: true });
                try {
                    const bn = await fetchLatestBuildNumber(), api = new DiscordApi(token, bn), user = await api.validateToken();
                    if (!user) return interaction.editReply('❌ Token không hợp lệ.');
                    if (modalId === 'tokeninfoModal') {
                        const emb = new EmbedBuilder().setColor(0x57F287).setTitle('Thông tin tài khoản').addFields({ name: 'Tên', value: escapeMarkdown(user.username), inline: true }, { name: 'ID', value: user.id, inline: true }, { name: 'Email', value: escapeMarkdown(user.email || 'Không có'), inline: true }, { name: 'Nitro', value: user.premium_type ? 'Có' : 'Không', inline: true });
                        return interaction.editReply({ embeds: [emb] });
                    }
                    const comp = new QuestAutocompleter(api, interaction.user.id, client, 'status');
                    const qs = await comp.fetchQuests();
                    if (!qs.length) return interaction.editReply('Không có quest nào.');
                    if (modalId === 'getorbModal') {
                        await interaction.editReply(`⏳ Đang farm **${qs.length}** quest cho **${escapeMarkdown(user.username)}**...`);
                        await comp.processAllQuests();
                        return interaction.editReply(`✅ Đã farm xong quest cho **${escapeMarkdown(user.username)}**.`);
                    }
                    let desc = qs.map(q => `${isCompleted(q) ? '✅' : isEnrolled(q) ? '🟡' : '⬜'} **${escapeMarkdown(getQuestName(q))}** - ${getTaskType(q) || 'N/A'} (${getSecondsDone(q)}/${getSecondsNeeded(q)}s) - **${escapeMarkdown(getQuestReward(q))}**`).join('\n');
                    return interaction.editReply({ embeds: [new EmbedBuilder().setTitle(`Quests của ${escapeMarkdown(user.username)}`).setDescription(truncate(desc, 4096)).setColor(0x5865F2)] });
                } catch (e) { return interaction.editReply(`❌ Lỗi: ${e.message}`); }
            }
        }
    } catch (err) {
        console.error('❌ Interaction error:', err);
        try {
            if (interaction.replied || interaction.deferred) await interaction.editReply({ content: `❌ Lỗi: ${err.message}` });
            else await interaction.reply({ content: `❌ Lỗi: ${err.message}`, ephemeral: true });
        } catch {}
    }
});

process.on('unhandledRejection', r => console.error('UnhandledRejection:', r));
process.on('uncaughtException', e => console.error('UncaughtException:', e));
process.on('SIGTERM', () => {
    for (const c of streamSessions.values()) c.cancel();
    for (const arr of userConnections.values()) for (const c of arr) c.cancel();
    process.exit(0);
});

client.login(BOT_TOKEN);