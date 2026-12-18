// ============================================================
// IMPORTS
// ============================================================
const { Client, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ActivityType, AttachmentBuilder } = require('discord.js');
const { joinVoiceChannel } = require('@discordjs/voice');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const axios = require('axios');
const chalk = require('chalk');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('crypto');

// ============================================================
// TOKEN & CONFIG
// ============================================================
let BOT_TOKEN = process.env.DISCORD_TOKEN || process.env.Dxt;
if (!BOT_TOKEN && fs.existsSync('bot_token.txt')) BOT_TOKEN = fs.readFileSync('bot_token.txt', 'utf8').trim();
if (!BOT_TOKEN) { console.error(chalk.red('❌ Thiếu DISCORD_TOKEN!')); process.exit(1); }

const GATEWAY_URL = 'wss://gateway.discord.gg/?v=9&encoding=json';
const sleep = ms => new Promise(r => setTimeout(r, ms));
function escapeMarkdown(text) { if (!text) return ''; return String(text).replace(/\*/g, '∗').replace(/_/g, '＿'); }
function truncate(str, maxLen = 1000) { if (!str) return ''; return str.length <= maxLen ? str : str.substring(0, maxLen - 3) + '...'; }
function truncateLinesSafe(str, maxLen = 1000) {
    if (!str) return ''; if (str.length <= maxLen) return str;
    const cut = str.substring(0, maxLen); const lastNewline = cut.lastIndexOf('\n');
    return lastNewline > 0 ? cut.substring(0, lastNewline) : cut;
}
async function checkUserToken(token, isBot = false) {
    try {
        const headers = { Authorization: isBot ? `Bot ${token}` : token, 'User-Agent': 'Mozilla/5.0' };
        const res = await axios.get('https://discord.com/api/v9/users/@me', { headers, timeout: 6000 });
        if (res.status === 200) return res.data.global_name || res.data.username || 'Unknown';
        return null;
    } catch { return null; }
}

// ============================================================
// STATE & CLIENT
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
// SWORD / VOICE / SPOTIFY HELPERS
// ============================================================
const CUSTOM_APP_ID = "1535223041074667533";
const GAME_ROTATE_SECONDS = 3 * 3600;
const USER_AGENTS = ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"];
const SPOTIFY_TRACKS = [
  { song: "bé bo", artist: "bé bo", album: "bé bo", track_id: "7GX5flRQZVHqQUqnSh9HJK", album_id: "l1XYcKePx7dqKAsOxDOBHw", duration_ms: 251667 },
  { song: "bé bo", artist: "bé bo", album: "dixia29", track_id: "0VjIjW4GlUZAMYd2vXMi3b", album_id: "4yP0hdKOZPNshxUOjY0cZj", duration_ms: 200040 },
  { song: "Chuyện Chúng Ta Sau Này", artist: "bé bo", album: "Chuyện Chúng Ta Sau Này", track_id: "1kHBzBLFOoGHSMCe6w0bqM", album_id: "0IFbAAoRc65CIg4DNGTpX", duration_ms: 256000 },
];
const GAME_LIST = [{ name: "Garena Free Fire" }, { name: "PUBG: BATTLEGROUNDS" }, { name: "League of Legends" }, { name: "Valorant" }, { name: "Genshin Impact" }, { name: "Honkai: Star Rail" }];
function randomHex(length) { return crypto.randomBytes(length).toString('hex'); }
function shuffleArray(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
function generateSessionId() { return randomHex(16); }
function logInfo(msg) { console.log(chalk.greenBright(`  ${msg}`)); }
function logError(msg) { console.log(chalk.redBright(`  ${msg}`)); }

function makeGameActivity(game, startTime) {
    return { type: 0, id: `game:${CUSTOM_APP_ID}`, name: game.name, application_id: CUSTOM_APP_ID, timestamps: { start: Math.floor(startTime * 1000) }, flags: 0 };
}
function makeSpotifyPresence(track, startMs, game = null, gameStartTime = null) {
    const endMs = startMs + track.duration_ms;
    const partyId = `spotify:${Math.floor(Math.random() * 1e17)}`;
    const spotifyActivity = { type: 2, id: 'spotify:1', name: 'Spotify', state: track.artist, details: track.song, flags: 48, session_id: generateSessionId(), sync_id: track.track_id, timestamps: { start: startMs, end: endMs }, assets: { large_image: `spotify:${track.album_id}`, large_text: track.album }, party: { id: partyId } };
    const activities = [spotifyActivity];
    if (game && gameStartTime) activities.unshift(makeGameActivity(game, gameStartTime));
    return { op: 3, d: { since: null, status: 'online', afk: false, activities } };
}
async function spotifyLoop(ws, displayName) {
    let playlist = shuffleArray([...SPOTIFY_TRACKS]), idx = 0, gamePool = shuffleArray([...GAME_LIST]), gameIdx = 0;
    let game = gamePool[0], gameStartTime = Date.now() / 1000;
    while (true) {
        try {
            if (ws.readyState !== WebSocket.OPEN) break;
            if (Date.now() / 1000 - gameStartTime >= GAME_ROTATE_SECONDS) {
                gameIdx++; const nextGame = gamePool[gameIdx % gamePool.length];
                if (nextGame.name === game.name && gamePool.length > 1) gameIdx++;
                game = gamePool[gameIdx % gamePool.length]; gameStartTime = Date.now() / 1000;
                logInfo(`${displayName} > Đổi game > ${game.name}`);
            }
            const track = playlist[idx % playlist.length]; const startMs = Date.now();
            ws.send(JSON.stringify(makeSpotifyPresence(track, startMs, game, gameStartTime)));
            logInfo(`${displayName} > ${game.name} | ${track.song} — ${track.artist}`);
            await sleep(track.duration_ms + 1000); idx++;
            if (idx % playlist.length === 0) playlist = shuffleArray(playlist);
        } catch (e) { logError(`Spotify loop error: ${e.message}`); break; }
    }
}
function heartbeat(ws, intervalMs) {
    const timer = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 1, d: null })); else clearInterval(timer); }, intervalMs);
    return timer;
}
function runVoiceConnection(token, displayName, guildId, channelId, voiceName) {
    let ws = null, heartbeatTimer = null, spotifyTask = null, sessionId = null, seq = null, resumeGateway = null, isCancelled = false;
    const connect = () => {
        if (isCancelled) return;
        const gateway = resumeGateway ? `${resumeGateway}?v=9&encoding=json` : GATEWAY_URL;
        ws = new WebSocket(gateway);
        ws.on('open', () => logInfo(`${displayName} > WebSocket opened`));
        ws.on('message', async data => {
            try {
                const payload = JSON.parse(data); const { op, t, d, s } = payload; if (s) seq = s;
                if (op === 10) {
                    if (heartbeatTimer) clearInterval(heartbeatTimer);
                    heartbeatTimer = heartbeat(ws, d.heartbeat_interval);
                    if (sessionId && resumeGateway) ws.send(JSON.stringify({ op: 6, d: { token, session_id: sessionId, seq } }));
                    else ws.send(JSON.stringify({ op: 2, d: { token, properties: { os: 'Windows', browser: 'Discord Client', device: '' }, intents: 0 } }));
                } else if (t === 'READY') {
                    sessionId = d.session_id; resumeGateway = d.resume_gateway_url;
                    logInfo(`${displayName} > ${voiceName}`);
                    ws.send(JSON.stringify({ op: 4, d: { guild_id: guildId, channel_id: channelId, self_mute: true, self_deaf: true, self_video: false, self_stream: true } }));
                    if (!spotifyTask) spotifyTask = spotifyLoop(ws, displayName);
                } else if (t === 'RESUMED') {
                    ws.send(JSON.stringify({ op: 4, d: { guild_id: guildId, channel_id: channelId, self_mute: true, self_deaf: true, self_video: false, self_stream: true } }));
                    if (!spotifyTask) spotifyTask = spotifyLoop(ws, displayName);
                } else if (t === 'VOICE_SERVER_UPDATE') {
                    setTimeout(() => {
                        if (ws.readyState === WebSocket.OPEN) {
                            ws.send(JSON.stringify({ op: 4, d: { guild_id: guildId, channel_id: channelId, self_mute: true, self_deaf: true, self_video: false, self_stream: true } }));
                            setTimeout(() => {
                                if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 18, d: { type: 'guild', guild_id: guildId, channel_id: channelId, preferred_region: 'vietnam', quality: 0, framerate: 15, width: 854, height: 480 } }));
                            }, 1000);
                        }
                    }, 1000);
                } else if (op === 7) ws.close();
                else if (op === 9) { if (!d) { sessionId = null; resumeGateway = null; seq = null; } setTimeout(() => ws.close(), 5000); }
            } catch (e) { logError(`${displayName} > Parse error: ${e.message}`); }
        });
        ws.on('close', () => { logError(`${displayName} > Connection closed`); if (heartbeatTimer) clearInterval(heartbeatTimer); spotifyTask = null; if (!isCancelled) setTimeout(connect, 3000); });
        ws.on('error', err => { logError(`${displayName} > WS error: ${err.message}`); ws.close(); });
    };
    connect();
    return { cancel: () => { isCancelled = true; if (ws && ws.readyState === WebSocket.OPEN) ws.close(1000); if (heartbeatTimer) clearInterval(heartbeatTimer); } };
}

// ============================================================
// ORB QUEST FARMER (FULL)
// ============================================================
const apiBase = "https://discord.com/api/v9";
const PROGRESS_INTERVAL = 2000;
const autoAccept = true;
const CONCURRENT_QUESTS = true;
const REQUEST_TIMEOUT = 30000;
const DASHBOARD_UPDATE_INTERVAL = 5000;
const GIF_URL = "https://cdn.discordapp.com/attachments/1497462771271336051/1533829815029862450/copy_7E2D8EB1-6ED1-4764-8F31-AAE3C5FAE32A.gif";
const supportedTasks = ["WATCH_VIDEO", "PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP", "PLAY_ACTIVITY", "WATCH_VIDEO_ON_MOBILE"];

async function fetchLatestBuildNumber() {
    const fallback = 504649;
    try {
        const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 12000);
        const res = await fetch("https://discord.com/app", { headers: { "User-Agent": "Mozilla/5.0" }, signal: controller.signal });
        clearTimeout(timeout);
        if (!res.ok) return fallback;
        const text = await res.text();
        const envMatch = text.match(/GLOBAL_ENV\s*=\s*({.*?});/);
        if (envMatch) { try { const env = JSON.parse(envMatch[1]); if (env.buildNumber) return parseInt(env.buildNumber); } catch {} }
        const scripts = [...text.matchAll(/src="\/assets\/([^"]+\.js)"/g)].map(m => m[1]);
        for (const asset of scripts.slice(-10).reverse()) {
            try {
                const body = await (await fetch(`https://discord.com/assets/${asset}`, { headers: { "User-Agent": "Mozilla/5.0" } })).text();
                const m = body.match(/buildNumber["\s:]+["\s]*(\d{5,7})/); if (m) return parseInt(m[1]);
            } catch {}
        }
        return fallback;
    } catch { return fallback; }
}
function makeSuperProperties(buildNumber) {
    return Buffer.from(JSON.stringify({ os: "Windows", browser: "Discord Client", release_channel: "stable", client_version: "1.0.9175", os_version: "10.0.26100", os_arch: "x64", app_arch: "x64", system_locale: "en-US", browser_user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9175 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36", browser_version: "32.2.7", client_build_number: buildNumber, native_build_number: 59498, client_event_source: null })).toString("base64");
}
class DiscordApi {
    constructor(token, buildNumber) {
        this.token = token;
        const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9175 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36";
        this.headers = { Authorization: token, "Content-Type": "application/json", Accept: "*/*", "Accept-Language": "en-US", "User-Agent": ua, "X-Super-Properties": makeSuperProperties(buildNumber), "X-Discord-Locale": "en-US", Origin: "https://discord.com", Referer: "https://discord.com/channels/@me" };
    }
    async get(p) { const c = new AbortController(); const t = setTimeout(() => c.abort(), REQUEST_TIMEOUT); try { return await fetch(`${apiBase}${p}`, { headers: this.headers, signal: c.signal }); } finally { clearTimeout(t); } }
    async post(p, d = null) { const c = new AbortController(); const t = setTimeout(() => c.abort(), REQUEST_TIMEOUT); try { return await fetch(`${apiBase}${p}`, { method: "POST", headers: this.headers, body: d ? JSON.stringify(d) : null, signal: c.signal }); } finally { clearTimeout(t); } }
    async validateToken() { try { const r = await this.get("/users/@me"); if (r.status === 200) return await r.json(); return null; } catch { return null; } }
}
function getVal(d, ...keys) { if (!d) return null; for (const k of keys) if (k in d) return d[k]; return null; }
function getTaskConfig(quest) { return getVal(quest.config || {}, "taskConfig", "task_config", "taskConfigV2", "task_config_v2"); }
function getQuestName(quest) {
    const cfg = quest.config || {}, msgs = cfg.messages || {};
    const name = getVal(msgs, "questName", "quest_name"); if (name) return name.trim();
    const game = getVal(msgs, "gameTitle", "game_title"); if (game) return game.trim();
    if (cfg.application?.name) return cfg.application.name;
    return `Quest#${quest.id || "?"}`;
}
function getQuestReward(quest) {
    const cfg = quest.config || {}, msgs = cfg.messages || {};
    const rewardName = getVal(msgs, "rewardName", "reward_name"); if (rewardName) return rewardName.trim();
    const rewardsConfig = getVal(cfg, "rewards_config", "rewardsConfig") || {};
    const rewards = rewardsConfig.rewards || cfg.rewards || [];
    const names = rewards.map(r => {
        const rMsgs = r.messages || {};
        return getVal(rMsgs, "name", "name_with_article", "nameWithArticle") || getVal(r, "name", "title") || "";
    }).filter(Boolean);
    return names.length ? names.join(" + ") : "Vật phẩm trong game";
}
function getExpiresAt(quest) { return getVal(quest.config || {}, "expiresAt", "expires_at"); }
function getUserStatus(quest) { const us = getVal(quest, "userStatus", "user_status"); return (us && typeof us === "object") ? us : {}; }
function isCompletable(quest) { const exp = getExpiresAt(quest); if (exp && new Date(exp) <= new Date()) return false; const tc = getTaskConfig(quest); if (!tc || !tc.tasks) return false; return supportedTasks.some(t => tc.tasks[t] !== undefined); }
function isEnrolled(quest) { return !!getVal(getUserStatus(quest), "enrolledAt", "enrolled_at"); }
function isCompleted(quest) { return !!getVal(getUserStatus(quest), "completedAt", "completed_at"); }
function getTaskType(quest) { const tc = getTaskConfig(quest); if (!tc || !tc.tasks) return null; for (const t of supportedTasks) if (tc.tasks[t] !== undefined) return t; return null; }
function getSecondsNeeded(quest) { const tc = getTaskConfig(quest), type = getTaskType(quest); return (tc && type) ? (tc.tasks[type].target || 0) : 0; }
function getSecondsDone(quest) { const type = getTaskType(quest); if (!type) return 0; const progress = getUserStatus(quest).progress || {}; return progress[type] ? (progress[type].value || 0) : 0; }

class QuestAutocompleter {
    constructor(api, userId, client, sessionId, parentSessionId = null) {
        this.api = api; this.userId = userId; this.client = client; this.sessionId = sessionId; this.parentSessionId = parentSessionId || sessionId;
        this.completedQuestIds = new Set(); this.sessionCompleted = 0; this.stopRequested = false; this.quests = []; this.onUpdate = null; this._isActive = true;
    }
    isStopped() { return !this._isActive || stopFlagsSession.get(this.parentSessionId) === true || stopFlagsSession.get(this.sessionId) === true || this.stopRequested; }
    async fetchQuests() { if (this.isStopped()) return []; try { const res = await this.api.get("/quests/@me"); if (res.status === 200) { const data = await res.json(); return data?.quests || (Array.isArray(data) ? data : []); } if (res.status === 429) { const b = await res.json(); await sleep((b.retry_after || 10) * 1000); return this.fetchQuests(); } return []; } catch { return []; } }
    async enrollQuest(quest) {
        const qid = quest.id;
        for (let a = 1; a <= 3; a++) {
            if (this.isStopped()) return false;
            try {
                const res = await this.api.post(`/quests/${qid}/enroll`, { location: 11, is_targeted: false, metadata_raw: null, metadata_sealed: null, traffic_metadata_raw: quest.traffic_metadata_raw || null, traffic_metadata_sealed: quest.traffic_metadata_sealed || null });
                if ([200, 201, 204].includes(res.status)) return true;
                if (res.status === 429) { const b = await res.json(); await sleep(((b.retry_after || 5) * 1000) + 1000); continue; }
            } catch {}
            await sleep(3000 * a);
        }
        return false;
    }
    async autoAcceptQuests(quests) {
        if (!autoAccept || this.isStopped()) return quests;
        const un = quests.filter(q => !isEnrolled(q) && !isCompleted(q) && isCompletable(q));
        if (!un.length) return quests;
        const ids = new Set();
        for (const q of un) { if (this.isStopped()) break; if (await this.enrollQuest(q)) ids.add(q.id); await sleep(2000 + Math.random() * 2000); }
        const up = await this.fetchQuests();
        const still = up.filter(q => ids.has(q.id) && !isEnrolled(q) && !isCompleted(q));
        if (still.length) { for (const q of still) { if (this.isStopped()) break; await this.enrollQuest(q); await sleep(3000); } return this.fetchQuests(); }
        return up;
    }
    async claimReward(quest) {
        const qid = quest.id; await sleep(8000);
        for (let a = 1; a <= 5; a++) {
            try {
                const chk = await this.api.get(`/quests/${qid}`);
                if (chk.status === 200) { const qd = await chk.json(); if (!isCompleted(qd)) { await sleep(5000); continue; } }
                const res = await this.api.post(`/quests/${qid}/claim-reward`, {});
                if (res.status === 200) return true;
                if (res.status === 429) { const b = await res.json(); await sleep((b.retry_after || 5) * 1000); continue; }
            } catch {}
            await sleep(5000);
        }
        return false;
    }
    updateQuestProgress(qid, done) { const q = this.quests.find(x => x.id === qid); if (q) q.done = Math.min(q.needed || 0, done); }
    markQuestDone(qid) { const q = this.quests.find(x => x.id === qid); if (q) q.done = q.needed || 0; }
    async completeVideo(quest) {
        const qid = quest.id, need = Math.max(0, getSecondsNeeded(quest) || 0);
        let done = Math.min(need, getSecondsDone(quest) || 0);
        while (done < need) {
            if (this.isStopped()) return;
            try {
                const res = await this.api.post(`/quests/${qid}/video-progress`, { timestamp: done + (PROGRESS_INTERVAL / 1000) + Math.random() * 0.5 });
                if (res.status === 200) {
                    const b = await res.json(), tt = getTaskType(quest);
                    if (b.progress?.[tt]?.value != null) done = Math.min(need, b.progress[tt].value);
                    this.updateQuestProgress(qid, done);
                    if (b.completed_at || done >= need) { await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.(); return; }
                } else if (res.status === 429) { const b = await res.json(); await sleep(((b.retry_after || 5) * 1000) + 1000); continue; }
            } catch {}
            await sleep(PROGRESS_INTERVAL); this.onUpdate?.();
        }
        try { await this.api.post(`/quests/${qid}/video-progress`, { timestamp: need }); } catch {}
        await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.();
    }
    async completeHeartbeat(quest) {
        const qid = quest.id, tt = getTaskType(quest), need = Math.max(0, getSecondsNeeded(quest) || 0);
        let done = Math.min(need, getSecondsDone(quest) || 0);
        const streamKey = tt.includes("STREAM") ? `call:0:${Math.floor(Math.random() * 29000) + 1000}` : "call:0:1";
        while (done < need) {
            if (this.isStopped()) return;
            try {
                const res = await this.api.post(`/quests/${qid}/heartbeat`, { stream_key: streamKey, terminal: false });
                if (res.status === 200) {
                    const b = await res.json();
                    if (b.progress?.[tt]?.value != null) done = Math.min(need, b.progress[tt].value);
                    this.updateQuestProgress(qid, done);
                    if (b.completed_at || done >= need) { await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.(); return; }
                } else if (res.status === 429) { const b = await res.json(); await sleep(((b.retry_after || 10) * 1000) + 1000); continue; }
            } catch {}
            await sleep(PROGRESS_INTERVAL); this.onUpdate?.();
        }
        try { await this.api.post(`/quests/${qid}/heartbeat`, { stream_key: streamKey, terminal: true }); } catch {}
        await this.claimReward(quest); this.sessionCompleted++; this.markQuestDone(qid); this.onUpdate?.();
    }
    async processQuest(q) {
        const id = q.id, tt = getTaskType(q);
        if (!tt || this.completedQuestIds.has(id) || this.isStopped()) return;
        if (["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE"].includes(tt)) await this.completeVideo(q);
        else await this.completeHeartbeat(q);
        this.completedQuestIds.add(id);
    }
    async processAllQuests() {
        if (this.isStopped()) return;
        let qs = await this.fetchQuests();
        if (!qs.length) { this.quests = []; this.onUpdate?.(); this._isActive = false; return; }
        qs = await this.autoAcceptQuests(qs);
        const act = qs.filter(q => isEnrolled(q) && !isCompleted(q) && isCompletable(q) && !this.completedQuestIds.has(q.id));
        if (!act.length) { this.quests = []; this.onUpdate?.(); this._isActive = false; return; }
        this.quests = act.map(q => ({ id: q.id, name: escapeMarkdown(getQuestName(q)), reward: escapeMarkdown(getQuestReward(q)), type: getTaskType(q), needed: getSecondsNeeded(q) || 0, done: getSecondsDone(q) || 0, status: 'running' }));
        this.onUpdate?.();
        if (CONCURRENT_QUESTS) await Promise.all(act.map(q => this.processQuest(q)));
        else for (const q of act) { if (this.isStopped()) break; await this.processQuest(q); await sleep(2000); }
        this._isActive = false; this.onUpdate?.();
    }
}

// ============================================================
// SCIENCE SPOOFER (BAGEGE FULL)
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
// STREAM BADGE FARMER (SPAWN WORKER YOUTUBE)
// ============================================================
async function startStreamFarm(userId, guildId, channelId, streamerToken, watcherToken, hoursLimit, videoUrl, onStatus) {
    let streamerName = null;
    try {
        const r = await axios.get('https://discord.com/api/v9/users/@me', { headers: { Authorization: streamerToken, 'User-Agent': 'Mozilla/5.0' }, timeout: 8000 });
        streamerName = r.data.global_name || r.data.username || 'Unknown';
    } catch { return { ok: false, msg: '❌ Streamer Token không hợp lệ!' }; }

    let watcherName = 'Không có watcher';
    if (watcherToken && watcherToken.trim()) {
        try {
            const wr = await axios.get('https://discord.com/api/v9/users/@me', { headers: { Authorization: watcherToken.trim(), 'User-Agent': 'Mozilla/5.0' }, timeout: 8000 });
            watcherName = wr.data.global_name || wr.data.username || 'Unknown';
        } catch { return { ok: false, msg: '❌ Watcher Token không hợp lệ!' }; }
    }

    const stopFlag = { stop: false };
    const sessionId = `stream_${Date.now()}_${randomHex(3)}`;
    const finalVideoUrl = (videoUrl && videoUrl.trim()) ? videoUrl.trim() : (process.env.STREAM_VIDEO_URL || 'https://youtu.be/KLuTLF3x9sA');

    const worker = spawn('node', [path.join(__dirname, 'stream_worker.js')], {
        stdio: 'inherit',
        env: {
            ...process.env,
            STREAMER_TOKEN: streamerToken,
            WATCHER_TOKEN: watcherToken || '',
            GUILD_ID: guildId,
            CHANNEL_ID: channelId,
            VIDEO_URL: finalVideoUrl
        }
    });
    worker.on('exit', code => console.log(chalk.yellow(`[StreamWorker] exited code=${code}`)));

    const sessionData = { stopFlag, cancel: () => { stopFlag.stop = true; try { worker.kill('SIGTERM'); } catch {} } };
    streamSessions.set(sessionId, sessionData);

    const stopRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`stop_stream_${sessionId}`).setLabel('🛑 Dừng Stream Farm').setStyle(ButtonStyle.Danger)
    );

    const startMs = Date.now(), limitMs = hoursLimit > 0 ? hoursLimit * 3600 * 1000 : Infinity;
    (async () => {
        while (!stopFlag.stop) {
            await sleep(60000);
            if (stopFlag.stop) break;
            const elapsed = Date.now() - startMs;
            if (elapsed >= limitMs) {
                if (onStatus) await onStatus(`✅ Hoàn tất treo Stream **${hoursLimit}h** cho **${escapeMarkdown(streamerName)}** (Watcher: **${escapeMarkdown(watcherName)}**).`, null);
                sessionData.cancel(); streamSessions.delete(sessionId); return;
            }
            const doneH = (elapsed / 3600000).toFixed(2);
            console.log(chalk.cyan(`[StreamFarm] ${streamerName} | Watcher: ${watcherName} | ${doneH}h`));
            if (onStatus && elapsed < 14 * 60 * 1000) {
                await onStatus(`🔴 **Đang treo Stream (Go Live thật)**\n• Streamer: **${escapeMarkdown(streamerName)}**\n• Watcher: **${escapeMarkdown(watcherName)}**\n• Kênh: <#${channelId}>\n• Nguồn: ${finalVideoUrl}\n• Đã chạy: **${doneH}h**${hoursLimit > 0 ? ` / ${hoursLimit}h` : ''}\n*(Sau 15 phút tiến độ chỉ ghi ra Log Railway)*`, stopRow);
            }
        }
    })();

    return { ok: true, sessionId, streamerName, watcherName, stopRow };
}

// ============================================================
// SPAM FEATURE (FULL)
// ============================================================
const SPAM_USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
];
function buildSpamHeaders(token, channelId = null) {
    const ua = SPAM_USER_AGENTS[Math.floor(Math.random() * SPAM_USER_AGENTS.length)];
    const locale = Math.random() < 0.5 ? "en-US" : "en-GB";
    const isMac = ua.includes("Macintosh");
    const dev = {
        os: isMac ? "Mac OS X" : "Windows", browser: "Chrome", device: "",
        system_locale: locale, browser_user_agent: ua, browser_version: ua.match(/Chrome\/([\d.]+)/)[1],
        os_version: isMac ? "10.15.7" : "10", referrer: "https://discord.com/", referring_domain: "discord.com",
        release_channel: "stable", client_build_number: Math.floor(Math.random() * 10000) + 290000, client_event_source: null,
    };
    const superProps = Buffer.from(JSON.stringify(dev)).toString('base64');
    return { Accept: "*/*", "Accept-Language": `${locale},${locale.split('-')[0]};q=0.9`, Authorization: token, "Content-Type": "application/json", "User-Agent": ua, "X-Super-Properties": superProps, Origin: "https://discord.com", Referer: channelId ? `https://discord.com/channels/@me/${channelId}` : "https://discord.com/channels/@me", "X-Discord-Locale": locale };
}
async function checkSpamToken(token) {
    try {
        const r = await fetch('https://discord.com/api/v10/users/@me', { method: 'GET', headers: buildSpamHeaders(token) });
        if (r.status === 200) { const data = await r.json(); return { ok: true, display: data.global_name || data.username || 'Unknown', data }; }
        if (r.status === 401) return { ok: false, display: "Token không hợp lệ", data: {} };
        if (r.status === 429) { const data = await r.json(); return { ok: false, display: `Rate limit (${data.retry_after || 5}s)`, data: {} }; }
        return { ok: false, display: `Lỗi ${r.status}`, data: {} };
    } catch (e) { return { ok: false, display: `Lỗi: ${e.message.slice(0, 20)}`, data: {} }; }
}
async function getSpamTokenName(token) { const res = await checkSpamToken(token); return res.ok ? res.display : "ErrorToken"; }
async function getSpamChannelName(token, channelId) {
    try {
        const r = await fetch(`https://discord.com/api/v10/channels/${channelId}`, { headers: buildSpamHeaders(token, channelId) });
        if (r.status === 200) { const data = await r.json(); return data.name || (data.recipients?.[0]?.username) || `Channel-${channelId}`; }
    } catch {}
    return `Channel-${channelId}`;
}
async function sendSpamTyping(token, channelId) {
    try { await fetch(`https://discord.com/api/v10/channels/${channelId}/typing`, { method: 'POST', headers: buildSpamHeaders(token, channelId) }); } catch {}
}
function addInvisible(content) {
    if (Math.floor(Math.random() * 3) === 0) {
        const chars = ['\u200B', '\u200C', '\u200D', '\u2060', '\u180E', '\uFEFF'];
        return content + chars[Math.floor(Math.random() * chars.length)];
    }
    return content;
}
async function spamLoop(token, channelId, messages, tags, delayMin, delayMax, stopFlag, msgIndex) {
    const tokenDisplay = await getSpamTokenName(token);
    const channelName = await getSpamChannelName(token, channelId);
    let sendCount = 0;
    while (!stopFlag.stop) {
        await sendSpamTyping(token, channelId);
        let idx = msgIndex.value; msgIndex.value = (msgIndex.value + 1) % messages.length;
        let message = messages[idx];
        if (tags && tags.length > 0) message = `# ${tags.join(' ')} ${message}`;
        message = addInvisible(message);
        const nonce = String(((Date.now() - 1420070400000) << 22) + Math.floor(Math.random() * 0x3FFFFF));
        try {
            const r = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, { method: 'POST', headers: buildSpamHeaders(token, channelId), body: JSON.stringify({ content: message, nonce, tts: false }) });
            if (r.status === 200) {
                sendCount++; console.log(chalk.green(`[${tokenDisplay}] Đã gửi #${sendCount} -> ${channelName}`));
                await sleep((delayMin + Math.random() * (delayMax - delayMin)) * 1000);
            } else if (r.status === 429) { const data = await r.json(); await sleep((data.retry_after || delayMin) * 1000); }
            else if (r.status === 401 || r.status === 404) { stopFlag.stop = true; }
            else if (r.status === 403) await sleep(5000);
            else await sleep(5000);
        } catch { await sleep(5000); }
    }
}
async function startSpam(userId, guildId, channelId, messages, userTokens, delayMin, delayMax, tags = []) {
    const msgIndex = { value: 0 }, validTokens = [];
    for (const token of userTokens) {
        const check = await checkSpamToken(token);
        if (check.ok) validTokens.push(token);
    }
    if (!validTokens.length) return { success: false, message: 'Không có token user nào hợp lệ!' };
    const stopFlag = { stop: false };
    const sessionId = `${userId}_${channelId}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    spamSessions.set(sessionId, { userId, channelId, stopFlag, tokens: validTokens });
    for (const token of validTokens) spamLoop(token, channelId, messages, tags, delayMin, delayMax, stopFlag, msgIndex).catch(() => {});
    return { success: true, message: `Spam đang chạy với ${validTokens.length} token user.` };
}
function stopSpam(userId, channelId) {
    let stopped = false;
    for (const [sid, session] of spamSessions.entries()) {
        if (session.userId === userId && (!channelId || session.channelId === channelId)) { session.stopFlag.stop = true; spamSessions.delete(sid); stopped = true; }
    }
    return stopped;
}
function stopAllSpam(userId) {
    let count = 0;
    for (const [sid, session] of spamSessions.entries()) {
        if (session.userId === userId) { session.stopFlag.stop = true; spamSessions.delete(sid); count++; }
    }
    return count;
}

// ============================================================
// AFK VOICE HELPERS
// ============================================================
function createUserConnection(token, name, guildId, channelId, userId) {
    const connId = `${userId}_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    let ws = null, heartbeatInterval = null, sessionId = null, sequence = null, resumeGatewayUrl = null, reconnectTimeout = null, isCancelled = false;
    const connect = () => {
        if (isCancelled) return;
        const gateway = resumeGatewayUrl ? `${resumeGatewayUrl}?v=9&encoding=json` : GATEWAY_URL;
        ws = new WebSocket(gateway);
        ws.on('open', () => console.log(chalk.cyan(`🔌 WebSocket mở cho ${name}`)));
        ws.on('message', data => {
            try {
                const payload = JSON.parse(data); const { op, t, s, d } = payload; if (s) sequence = s;
                if (op === 10) {
                    if (heartbeatInterval) clearInterval(heartbeatInterval);
                    heartbeatInterval = setInterval(() => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 1, d: null })); }, d.heartbeat_interval);
                    if (sessionId && resumeGatewayUrl) ws.send(JSON.stringify({ op: 6, d: { token, session_id: sessionId, seq: sequence } }));
                    else ws.send(JSON.stringify({ op: 2, d: { token, properties: { os: 'Windows', browser: 'Discord Client', device: '' }, intents: 0 } }));
                }
                if (t === 'READY' || t === 'RESUMED') { sessionId = d.session_id; resumeGatewayUrl = d.resume_gateway_url; if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 4, d: { guild_id: guildId, channel_id: channelId, self_mute: true, self_deaf: true, self_video: false, self_stream: false } })); }
                if (op === 7 || op === 9) ws.close();
            } catch {}
        });
        ws.on('close', code => { console.log(chalk.yellow(`⚠️ WebSocket đóng cho ${name} (code ${code})`)); if (heartbeatInterval) clearInterval(heartbeatInterval); heartbeatInterval = null; if (!isCancelled && code !== 1000) reconnectTimeout = setTimeout(connect, 3000); });
        ws.on('error', err => console.error(chalk.red(`❌ Lỗi WebSocket cho ${name}: ${err.message}`)));
    };
    connect();
    return { id: connId, cancel: () => { isCancelled = true; if (reconnectTimeout) clearTimeout(reconnectTimeout); if (heartbeatInterval) clearInterval(heartbeatInterval); if (ws?.readyState === WebSocket.OPEN) ws.close(1000); }, token, name, guildId, channelId, userId, message: null, type: 'afk' };
}
async function sendTokenEmbed(interaction, conn, isActive = true) {
    const embed = new EmbedBuilder().setTitle(`Token: ${escapeMarkdown(conn.name)}`).setDescription(`Phòng: <#${conn.channelId}> (Guild: ${conn.guildId})`).setColor(isActive ? 0x00FF00 : 0xED4245).addFields({ name: 'Trạng thái', value: isActive ? '🟢 Đang treo' : '🔴 Đã dừng', inline: true }, { name: 'Token', value: `\`${conn.token.substring(0, 20)}...\``, inline: true }).setFooter({ text: `ID: ${conn.id}` });
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`stop_token_${conn.id}`).setLabel(`🛑 Dừng ${conn.name}`).setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId('history_view').setLabel('📜 Lịch sử').setStyle(ButtonStyle.Secondary));
    if (!isActive) row.components[0].setDisabled(true);
    return await interaction.followUp({ embeds: [embed], components: isActive ? [row] : [] });
}
function generateGroupedEmbed(conns) {
    let desc = ''; const rows = []; let currentRow = new ActionRowBuilder(); let count = 0;
    conns.forEach((conn, i) => {
        desc += `**${i + 1}.** ${escapeMarkdown(conn.name)} - <#${conn.channelId}> 🟢 Đang treo\n`;
        currentRow.addComponents(new ButtonBuilder().setCustomId(`stop_token_${conn.id}`).setLabel(`🛑 Dừng ${conn.name}`).setStyle(ButtonStyle.Danger));
        count++;
        if (count === 5) { rows.push(currentRow); currentRow = new ActionRowBuilder(); count = 0; }
    });
    if (count > 0) { currentRow.addComponents(new ButtonBuilder().setCustomId('history_view').setLabel('📜 Lịch sử').setStyle(ButtonStyle.Secondary)); rows.push(currentRow); }
    return { embed: new EmbedBuilder().setTitle(`🚀 Đã thêm ${conns.length} tokens thành công!`).setDescription(desc).setColor(0x00FF00), rows };
}
function buildHistoryComponents(filteredHistory) {
    if (!filteredHistory.length) return [];
    if (filteredHistory.length >= 2) return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('stop_all_tokens').setLabel(`🛑 Dừng tất cả (${filteredHistory.length} token)`).setStyle(ButtonStyle.Danger))];
    const item = filteredHistory[0];
    return [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`stop_token_${item.id}`).setLabel(`🛑 Dừng ${item.name}`).setStyle(ButtonStyle.Danger))];
}
async function renderHistoryMessage(userId, interaction) {
    const history = userHistory.get(userId) || [], filteredHistory = history.filter(h => h.isActive === true);
    if (!filteredHistory.length) { const msg = await interaction.editReply({ content: '📭 Bạn không có token nào đang treo.' }); activeHistoryMessages.set(userId, msg); return; }
    let desc = ''; const reversed = [...filteredHistory].reverse().slice(0, 20);
    reversed.forEach((item, i) => { desc += `**${i + 1}.** ${escapeMarkdown(item.name)} - <#${item.channelId}> 🟢 Đang treo\n`; });
    if (filteredHistory.length > 20) desc += `\n... và ${filteredHistory.length - 20} token nữa.`;
    const embed = new EmbedBuilder().setTitle('📜 Lịch sử Treo Token').setDescription(desc).setColor(0x5865F2).setFooter({ text: `Có ${filteredHistory.length} token đang treo` });
    const msg = await interaction.editReply({ embeds: [embed], components: buildHistoryComponents(filteredHistory) });
    activeHistoryMessages.set(userId, msg);
}

// ============================================================
// COMMANDS
// ============================================================
const commands = [
    new SlashCommandBuilder().setName('afk').setDescription('Hiển thị bảng điều khiển treo voice'),
    new SlashCommandBuilder().setName('getorb').setDescription('Menu farm nhiệm vụ Orb Quest'),
    new SlashCommandBuilder().setName('tokeninfo').setDescription('Xem thông tin tài khoản từ token'),
    new SlashCommandBuilder().setName('status').setDescription('Xem trạng thái quest của token'),
    new SlashCommandBuilder().setName('hyper').setDescription('Lên HypeSquad - chọn 1 trong 3 house'),
    new SlashCommandBuilder().setName('sword').setDescription('Treo voice với Spotify + Game (dùng user token)'),
    new SlashCommandBuilder().setName('help').setDescription('Hướng dẫn sử dụng bot'),
    new SlashCommandBuilder().setName('imagelink').setDescription('Đăng tin rao bán acc kèm hình ảnh')
        .addStringOption(o => o.setName('link').setDescription('Link hình ảnh').setRequired(true))
        .addStringOption(o => o.setName('noi_dung').setDescription('Lời nhắn').setRequired(true))
        .addStringOption(o => o.setName('id_kênh').setDescription('ID kênh').setRequired(true)),
    new SlashCommandBuilder().setName('spam').setDescription('Bắt đầu spam bằng user token (dùng modal)'),
    new SlashCommandBuilder().setName('nhay').setDescription('Spam nhiều tin nhắn + tag (nhập cấu hình ngoài, nội dung trong modal)')
        .addStringOption(o => o.setName('tokens').setDescription('Danh sách token').setRequired(true))
        .addStringOption(o => o.setName('channel_id').setDescription('ID kênh cần spam').setRequired(true))
        .addNumberOption(o => o.setName('delay_min').setDescription('Delay tối thiểu (giây)').setMinValue(1).setRequired(true))
        .addNumberOption(o => o.setName('delay_max').setDescription('Delay tối đa (giây)').setMinValue(1).setRequired(true))
        .addStringOption(o => o.setName('tags').setDescription('ID người dùng cần tag').setRequired(false)),
    new SlashCommandBuilder().setName('stop').setDescription('Dừng spam').addStringOption(o => o.setName('channel_id').setDescription('ID kênh').setRequired(false)),
    new SlashCommandBuilder().setName('dung').setDescription('Dừng spam (alias /stop)').addStringOption(o => o.setName('channel_id').setDescription('ID kênh').setRequired(false)),
    new SlashCommandBuilder().setName('bagege').setDescription('Farm giờ chơi (cây kiếm) & số lượng game')
        .addStringOption(o => o.setName('mode').setDescription('Chế độ').addChoices(
            { name: 'Cả hai (Live Idle + Game Count)', value: 'both' },
            { name: 'Cây kiếm (Live Idle 1x)', value: 'hours' },
            { name: 'Máy chơi game (Game Count)', value: 'count' }
        ))
        .addNumberOption(o => o.setName('hours').setDescription('Số giờ Live Idle thực tế (mặc định 5)').setMinValue(0.1).setMaxValue(24))
        .addIntegerOption(o => o.setName('loops').setDescription('Số vòng (mặc định 1)').setMinValue(1).setMaxValue(5)),
    new SlashCommandBuilder().setName('streamfarm').setDescription('Treo Go Live thật từ link YouTube lấy huy hiệu Stream')
        .addStringOption(o => o.setName('guild_id').setDescription('Guild ID').setRequired(true))
        .addStringOption(o => o.setName('channel_id').setDescription('Voice Channel ID').setRequired(true))
        .addNumberOption(o => o.setName('hours').setDescription('Số giờ muốn treo (0 = chạy mãi)').setMinValue(0).setRequired(true))
        .addStringOption(o => o.setName('youtube_url').setDescription('Link YouTube hoặc mp4 (mặc định Norway 4K)').setRequired(false)),
];

// ============================================================
// READY
// ============================================================
client.once(Events.ClientReady, async () => {
    console.log(chalk.green(`✅ Bot logged in as: ${client.user.tag}`));
    client.user.setPresence({ activities: [{ name: 'owner : <@1331884673718288413>', type: ActivityType.Playing }], status: 'idle' });
    const rest = new REST({ version: '10' }).setToken(BOT_TOKEN);
    try { await rest.put(Routes.applicationCommands(client.user.id), { body: commands }); console.log('Slash commands registered.'); } catch (e) { console.error('Error registering commands:', e); }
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
                    '**`/afk`** – Bảng điều khiển treo voice',
                    '**`/getorb`** – Farm nhiệm vụ Orb Quest',
                    '**`/tokeninfo`** – Xem thông tin tài khoản từ token',
                    '**`/status`** – Xem trạng thái quest của token',
                    '**`/hyper`** – Lên HypeSquad',
                    '**`/sword`** – Treo voice + Spotify + Game',
                    '**`/imagelink`** – Đăng tin bán acc kèm ảnh',
                    '**`/spam`** – Spam bằng user token',
                    '**`/nhay`** – Nhập cấu hình ngoài, nội dung trong modal',
                    '**`/bagege`** – Farm cây kiếm & game count',
                    '**`/streamfarm`** – Treo Go Live thật từ YouTube lấy huy hiệu Stream',
                    '**`/stop`** / **`/dung`** – Dừng spam',
                    '**`/help`** – Hiển thị hướng dẫn này'
                ].join('\n'));
                const m = await interaction.reply({ embeds: [embed] });
                setTimeout(() => m.delete().catch(() => {}), 180000);
                return;
            }

            if (cmd === 'imagelink') {
                const imageUrl = interaction.options.getString('link'), messageContent = interaction.options.getString('noi_dung'), channelId = interaction.options.getString('id_kênh');
                const targetChannel = interaction.guild.channels.cache.get(channelId);
                if (!targetChannel) return interaction.reply({ content: `❌ Không tìm thấy kênh ID: ${channelId}.`, ephemeral: true });
                if (!targetChannel.permissionsFor(client.user).has('SendMessages')) return interaction.reply({ content: `❌ Bot không có quyền gửi tin nhắn vào kênh <#${channelId}>.`, ephemeral: true });
                try {
                    await interaction.deferReply({ ephemeral: true });
                    await targetChannel.send({ content: messageContent, files: [new AttachmentBuilder(imageUrl)], allowedMentions: { parse: ['everyone', 'roles'] } });
                    await interaction.editReply({ content: `✅ Đã đăng tin thành công tại <#${channelId}>!` });
                } catch {
                    try { await targetChannel.send({ content: `${messageContent}\n${imageUrl}`, allowedMentions: { parse: ['everyone', 'roles'] } }); await interaction.editReply({ content: `✅ Đã gửi tin (Ảnh dạng link do lỗi tải).` }); }
                    catch (e) { await interaction.editReply({ content: `❌ Lỗi gửi tin: ${e.message}` }); }
                }
                return;
            }

            if (cmd === 'spam') {
                const modal = new ModalBuilder().setCustomId('spamModal').setTitle('Spam một tin nhắn').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('tokens').setLabel('Tokens (mỗi dòng một token)').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('delay_min').setLabel('Delay min (giây)').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('delay_max').setLabel('Delay max (giây)').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('message').setLabel('Nội dung tin nhắn').setStyle(TextInputStyle.Paragraph).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }

            if (cmd === 'nhay') {
                const tokenRaw = interaction.options.getString('tokens'), channelId = interaction.options.getString('channel_id');
                const delayMin = interaction.options.getNumber('delay_min'), delayMax = interaction.options.getNumber('delay_max'), tagsRaw = interaction.options.getString('tags') || '';
                if (delayMin <= 0 || delayMax < delayMin) return interaction.reply({ content: '⚠️ Delay không hợp lệ.', ephemeral: true });
                if (!/^\d+$/.test(channelId)) return interaction.reply({ content: 'Channel ID không hợp lệ!', ephemeral: true });
                const tokens = tokenRaw.split(/[\n,]+/).map(t => t.trim()).filter(Boolean);
                if (!tokens.length) return interaction.reply({ content: '❌ Bạn chưa nhập token nào!', ephemeral: true });
                const tags = tagsRaw.split(/[\n,]+/).map(t => t.trim()).filter(Boolean).map(id => `<@${id}>`);
                pendingNhayData.set(interaction.user.id, { tokens, channelId, delayMin, delayMax, tags, guildId: interaction.guild?.id || null });
                const modal = new ModalBuilder().setCustomId('nhayModal').setTitle('Nhập nội dung spam').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('messages').setLabel('Nội dung (mỗi dòng một tin)').setStyle(TextInputStyle.Paragraph).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }

            if (cmd === 'stop' || cmd === 'dung') {
                const ch = interaction.options.getString('channel_id'), uid = interaction.user.id;
                if (ch?.trim()) { const stopped = stopSpam(uid, ch.trim()); await interaction.reply({ content: stopped ? `⏹ Đã dừng phiên spam ở kênh ${ch}` : 'Bạn không có phiên spam nào cho kênh này.', ephemeral: true }); }
                else { const count = stopAllSpam(uid); await interaction.reply({ content: count > 0 ? `⏹ Đã dừng tất cả ${count} phiên spam.` : 'Hiện bạn không có phiên spam nào.', ephemeral: true }); }
                return;
            }

            if (cmd === 'afk') {
                const embed = new EmbedBuilder().setTitle('⚡ BẢNG ĐIỀU KHIỂN CÁ NHÂN ⚡').setDescription('*(Dành cho tất cả mọi người)*').setColor(0x5865F2).addFields({ name: '🔑 Quản Lý Treo Voice:', value: '• **🤖 Treo Bằng Bot**: Treo bot chính vào voice.\n• **🛑 Dừng Treo Bot**: Dừng bot chính.\n• **➕ Add Tokens User**: Thêm token user.\n• **🤖 Thêm Bot Token**: Thêm token bot khác.\n• **📜 Lịch sử Treo Token**: Xem lại lịch sử.\n• **🛑 Dừng Tokens Của Tôi**: Dừng các token bạn đã thêm.' });
                const row1 = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('treo_bot').setLabel('🤖 Treo Bằng Bot').setStyle(ButtonStyle.Success),
                    new ButtonBuilder().setCustomId('stop_bot').setLabel('🛑 Dừng Treo Bot').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId('add_user_tokens').setLabel('➕ Add Tokens User').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId('add_bot_token').setLabel('🤖 Thêm Bot Token').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId('history_view').setLabel('📜 Lịch sử').setStyle(ButtonStyle.Secondary)
                );
                const row2 = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('stop_my_tokens').setLabel('🛑 Dừng Tokens Của Tôi').setStyle(ButtonStyle.Secondary));
                await interaction.reply({ embeds: [embed], components: [row1, row2] }); return;
            }

            if (cmd === 'getorb') {
                const modal = new ModalBuilder().setCustomId('getorbModal').setTitle('Nhập Token Discord').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('tokenInput').setLabel('Token (chỉ 1 dòng)').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(120))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'tokeninfo') {
                const modal = new ModalBuilder().setCustomId('tokeninfoModal').setTitle('Kiểm tra Token').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('tokenInput').setLabel('Token').setStyle(TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'status') {
                const modal = new ModalBuilder().setCustomId('statusModal').setTitle('Xem Quest của Token').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('tokenInput').setLabel('Token').setStyle(TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (cmd === 'hyper') {
                const embed = new EmbedBuilder().setTitle('Chọn Huy Hiệu HypeSquad').setDescription('Nhấn nút và dán User Token của bạn để đổi huy hiệu').setColor(0x5865F2);
                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('hype_1').setEmoji({ id: '1498562775931293789' }).setLabel('Bravery').setStyle(ButtonStyle.Danger),
                    new ButtonBuilder().setCustomId('hype_2').setEmoji({ id: '1498562891916378252' }).setLabel('Brilliance').setStyle(ButtonStyle.Primary),
                    new ButtonBuilder().setCustomId('hype_3').setEmoji({ id: '1511360925771239544' }).setLabel('Balance').setStyle(ButtonStyle.Success)
                );
                await interaction.reply({ embeds: [embed], components: [row] }); return;
            }
            if (cmd === 'sword') {
                const modal = new ModalBuilder().setCustomId('sword_modal').setTitle('Nhập thông tin treo voice + Spotify').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('token').setLabel('User Token').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('guild_id').setLabel('Guild ID').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID (Voice)').setStyle(TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }

            if (cmd === 'bagege') {
                const mode = interaction.options.getString('mode') || 'both';
                const hours = interaction.options.getNumber('hours') || 5;
                const loops = interaction.options.getInteger('loops') || 1;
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
                const youtubeUrl = interaction.options.getString('youtube_url') || 'https://youtu.be/KLuTLF3x9sA';
                if (!/^\d+$/.test(guildId) || !/^\d+$/.test(channelId)) return interaction.reply({ content: '❌ Guild/Channel ID không hợp lệ!', ephemeral: true });
                pendingStreamData.set(interaction.user.id, { guildId, channelId, hours, youtubeUrl });
                const modal = new ModalBuilder().setCustomId('streamfarmModal').setTitle('Stream Badge Farmer (Go Live)').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('streamer_token').setLabel('Streamer Token').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('watcher_token').setLabel('Watcher Token (tuỳ chọn)').setStyle(TextInputStyle.Paragraph).setRequired(false))
                );
                await interaction.showModal(modal); return;
            }
        }

        if (interaction.isButton()) {
            const { customId, user } = interaction;

            if (customId === 'treo_bot') {
                const modal = new ModalBuilder().setCustomId('treo_bot_modal').setTitle('Treo Room Bằng Bot').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('guild_id').setLabel('Guild ID').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (customId === 'stop_bot') {
                if (botVoiceConnection) { botVoiceConnection.destroy(); botVoiceConnection = null; await interaction.reply({ content: '🛑 Đã dừng Bot chính!' }); }
                else await interaction.reply({ content: '⚠️ Bot không treo room nào.' });
                return;
            }
            if (customId === 'add_user_tokens') {
                const modal = new ModalBuilder().setCustomId('add_tokens_modal').setTitle('Add Tokens User Treo Room').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('tokens').setLabel('Danh sách Tokens User (mỗi token 1 dòng)').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('guild_id').setLabel('Guild ID').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (customId === 'add_bot_token') {
                const modal = new ModalBuilder().setCustomId('add_bot_modal').setTitle('Thêm Bot Token Treo Room').addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('bot_token').setLabel('Token Bot').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('guild_id').setLabel('Guild ID').setStyle(TextInputStyle.Short).setRequired(true)),
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel_id').setLabel('Channel ID').setStyle(TextInputStyle.Short).setRequired(true))
                );
                await interaction.showModal(modal); return;
            }
            if (customId === 'history_view') {
                await interaction.deferReply();
                await renderHistoryMessage(user.id, interaction); return;
            }
            if (customId === 'stop_my_tokens') {
                const conns = userConnections.get(user.id) || [];
                if (!conns.length) { await interaction.reply({ content: '⚠️ Bạn không có Tokens nào đang treo.' }); return; }
                await interaction.deferReply();
                for (const conn of conns) { conn.cancel(); const history = userHistory.get(user.id) || []; const histItem = history.find(h => h.id === conn.id); if (histItem) histItem.isActive = false; userHistory.set(user.id, history); }
                userConnections.delete(user.id);
                if (userGroupMessages.has(user.id)) { try { await userGroupMessages.get(user.id).message.delete().catch(() => {}); } catch {} userGroupMessages.delete(user.id); }
                await interaction.editReply({ content: `🛑 Đã dừng toàn bộ ${conns.length} User Tokens!` }); return;
            }
            if (customId.startsWith('stop_token_')) {
                const connId = customId.replace('stop_token_', ''), conns = userConnections.get(user.id) || [];
                const connIndex = conns.findIndex(c => c.id === connId);
                if (connIndex === -1) { await interaction.reply({ content: '⚠️ Token này đã dừng hoặc không tồn tại.' }); return; }
                const conn = conns[connIndex]; conn.cancel(); conns.splice(connIndex, 1);
                if (!conns.length) userConnections.delete(user.id); else userConnections.set(user.id, conns);
                const history = userHistory.get(user.id) || []; const histItem = history.find(h => h.id === conn.id); if (histItem) histItem.isActive = false; userHistory.set(user.id, history);
                await interaction.reply({ content: `🛑 Đã dừng token của **${conn.name}**` }); return;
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
                const houseNames = { 1: 'Bravery (Đỏ)', 2: 'Brilliance (Tím)', 3: 'Balance (Xanh)' };
                const modal = new ModalBuilder().setCustomId('hypeModal').setTitle(`Đổi sang ${houseNames[houseId]}`).addComponents(
                    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('userToken').setLabel('User Token').setStyle(TextInputStyle.Paragraph).setRequired(true))
                );
                await interaction.showModal(modal); return;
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

                const res = await startStreamFarm(interaction.user.id, data.guildId, data.channelId, streamerToken, watcherToken, data.hours, data.youtubeUrl, async (text, row) => {
                    try { await interaction.editReply({ content: text, embeds: [], components: row ? [row] : [] }); } catch {}
                });
                if (!res.ok) return interaction.editReply({ content: res.msg });

                const embed = new EmbedBuilder().setTitle('🔴 Stream Badge Farmer Đã Bật').setColor(0xED4245)
                    .addFields(
                        { name: 'Streamer', value: escapeMarkdown(res.streamerName), inline: true },
                        { name: 'Watcher', value: escapeMarkdown(res.watcherName), inline: true },
                        { name: 'Kênh', value: `<#${data.channelId}>`, inline: true },
                        { name: 'Nguồn video', value: data.youtubeUrl.slice(0, 100), inline: false },
                        { name: 'Thời gian', value: data.hours > 0 ? `${data.hours} giờ (1x thực tế)` : 'Chạy liên tục đến khi dừng', inline: false }
                    ).setFooter({ text: 'Worker dùng yt-dlp + ffmpeg bật Go Live thật. Nhớ bật Data & Privacy!' });

                await interaction.editReply({ content: null, embeds: [embed], components: [res.stopRow] });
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
                const tokensRaw = interaction.fields.getTextInputValue('tokens'), channelId = interaction.fields.getTextInputValue('channel_id');
                const delayMin = parseFloat(interaction.fields.getTextInputValue('delay_min')), delayMax = parseFloat(interaction.fields.getTextInputValue('delay_max'));
                const message = interaction.fields.getTextInputValue('message');
                if (isNaN(delayMin) || isNaN(delayMax) || delayMin <= 0 || delayMax < delayMin) return interaction.reply({ content: '⚠️ Delay không hợp lệ.', ephemeral: true });
                if (!/^\d+$/.test(channelId)) return interaction.reply({ content: 'Channel ID không hợp lệ!', ephemeral: true });
                const tokens = tokensRaw.split(/[\n,]+/).map(t => t.trim()).filter(Boolean);
                if (!tokens.length || !message.trim()) return interaction.reply({ content: '❌ Thiếu token hoặc nội dung!', ephemeral: true });
                await interaction.deferReply();
                const result = await startSpam(interaction.user.id, interaction.guild?.id || null, channelId, [message.trim()], tokens, delayMin, delayMax);
                await interaction.editReply(result.success ? `✅ ${result.message} Kênh: <#${channelId}>` : `❌ ${result.message}`);
                return;
            }
            if (modalId === 'nhayModal') {
                const messagesRaw = interaction.fields.getTextInputValue('messages'), pendingData = pendingNhayData.get(interaction.user.id);
                if (!pendingData) return interaction.reply({ content: '❌ Phiên nhập liệu đã hết hạn.', ephemeral: true });
                const messages = messagesRaw.split(/[\n,]+/).map(m => m.trim()).filter(Boolean);
                if (!messages.length) return interaction.reply({ content: '❌ Chưa nhập nội dung!', ephemeral: true });
                await interaction.deferReply();
                const result = await startSpam(interaction.user.id, pendingData.guildId, pendingData.channelId, messages, pendingData.tokens, pendingData.delayMin, pendingData.delayMax, pendingData.tags);
                pendingNhayData.delete(interaction.user.id);
                await interaction.editReply(result.success ? `✅ ${result.message} Kênh: <#${pendingData.channelId}>` : `❌ ${result.message}`);
                return;
            }
            if (modalId === 'sword_modal') {
                const token = interaction.fields.getTextInputValue('token').trim(), guildId = interaction.fields.getTextInputValue('guild_id').trim(), channelId = interaction.fields.getTextInputValue('channel_id').trim();
                if (!token || !guildId || !channelId) return interaction.reply({ content: '❌ Điền đầy đủ thông tin.', ephemeral: true });
                await interaction.deferReply({ ephemeral: true });
                const userInfo = await checkUserToken(token, false);
                if (!userInfo) return interaction.editReply('❌ Token không hợp lệ.');
                const uid = interaction.user.id, connId = `${uid}_sword_${Date.now()}`;
                const connection = runVoiceConnection(token, userInfo, guildId, channelId, `${guildId}/${channelId}`);
                if (!userConnections.has(uid)) userConnections.set(uid, []);
                userConnections.get(uid).push({ id: connId, cancel: connection.cancel, token, name: userInfo, guildId, channelId, userId: uid, type: 'sword' });
                await interaction.editReply(`✅ Đã bắt đầu treo voice + Spotify cho **${userInfo}** tại <#${channelId}>.`);
                return;
            }
            if (modalId === 'treo_bot_modal') {
                const guildId = interaction.fields.getTextInputValue('guild_id'), channelId = interaction.fields.getTextInputValue('channel_id');
                if (botVoiceConnection) return interaction.reply({ content: '⚠️ Bot đang treo room rồi!' });
                try {
                    const guild = client.guilds.cache.get(guildId);
                    if (!guild) return interaction.reply({ content: '❌ Không tìm thấy Guild ID.' });
                    const channel = guild.channels.cache.get(channelId);
                    if (!channel || channel.type !== 2) return interaction.reply({ content: '❌ Không tìm thấy Voice Channel hợp lệ.' });
                    botVoiceConnection = joinVoiceChannel({ channelId, guildId, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true, selfMute: true });
                    await interaction.reply({ embeds: [new EmbedBuilder().setTitle('🚀 Bot Đã Treo Thành Công!').setDescription(`Bot **${client.user.tag}** đang treo tại room <#${channelId}>.`).setColor(0x00FF00)] });
                } catch (err) { await interaction.reply({ content: `❌ Lỗi: ${err.message}` }); }
                return;
            }
            if (modalId === 'add_tokens_modal') {
                const uid = interaction.user.id, rawTokens = interaction.fields.getTextInputValue('tokens').split('\n').map(t => t.trim()).filter(Boolean);
                const guildId = interaction.fields.getTextInputValue('guild_id'), channelId = interaction.fields.getTextInputValue('channel_id');
                const validTokens = [];
                for (const tk of rawTokens) { const name = await checkUserToken(tk, false); if (name) validTokens.push({ token: tk, name }); }
                if (!validTokens.length) return interaction.reply({ content: '❌ Không có Token User nào hợp lệ!' });
                await interaction.deferReply();
                const addedConns = [];
                for (const { token, name } of validTokens) {
                    const conn = createUserConnection(token, name, guildId, channelId, uid);
                    if (!userConnections.has(uid)) userConnections.set(uid, []); userConnections.get(uid).push(conn); addedConns.push(conn);
                    if (!userHistory.has(uid)) userHistory.set(uid, []); userHistory.get(uid).push({ id: conn.id, name, token, guildId, channelId, timestamp: Date.now(), isActive: true });
                }
                if (addedConns.length === 1) { const message = await sendTokenEmbed(interaction, addedConns[0], true); addedConns[0].message = message; }
                else { const { embed, rows } = generateGroupedEmbed(addedConns); const message = await interaction.followUp({ embeds: [embed], components: rows }); userGroupMessages.set(uid, { message, connIds: addedConns.map(c => c.id) }); }
                await interaction.editReply({ embeds: [new EmbedBuilder().setTitle('🚀 Thêm Tokens Thành Công!').setDescription(`Đã kích hoạt **${addedConns.length}** tokens vào room <#${channelId}>.`).setColor(0x00FF00)] });
                return;
            }
            if (modalId === 'add_bot_modal') {
                const uid = interaction.user.id, botToken = interaction.fields.getTextInputValue('bot_token').trim();
                const guildId = interaction.fields.getTextInputValue('guild_id'), channelId = interaction.fields.getTextInputValue('channel_id');
                if (!botToken || botToken.length < 50) return interaction.reply({ content: '❌ Token không hợp lệ!' });
                const name = await checkUserToken(botToken, true); if (!name) return interaction.reply({ content: '❌ Token bot không hợp lệ!' });
                await interaction.deferReply();
                const conn = createUserConnection(botToken, name, guildId, channelId, uid);
                if (!userConnections.has(uid)) userConnections.set(uid, []); userConnections.get(uid).push(conn);
                if (!userHistory.has(uid)) userHistory.set(uid, []); userHistory.get(uid).push({ id: conn.id, name, token: botToken, guildId, channelId, timestamp: Date.now(), isActive: true });
                const message = await sendTokenEmbed(interaction, conn, true); conn.message = message;
                await interaction.editReply({ content: `✅ Đã thêm bot **${escapeMarkdown(name)}** vào room <#${channelId}>.` });
                return;
            }
            if (modalId === 'tokeninfoModal') {
                const token = interaction.fields.getTextInputValue('tokenInput').trim(); await interaction.deferReply({ ephemeral: true });
                try {
                    const bn = await fetchLatestBuildNumber(), api = new DiscordApi(token, bn), user = await api.validateToken();
                    if (!user) { await interaction.editReply('Token không hợp lệ.'); return; }
                    const embed = new EmbedBuilder().setColor(0x57F287).setTitle('Thông tin tài khoản').addFields({ name: 'Tên', value: escapeMarkdown(`${user.username}#${user.discriminator || '0'}`), inline: true }, { name: 'ID', value: user.id, inline: true }, { name: 'Email', value: escapeMarkdown(user.email || 'Không có'), inline: true }, { name: 'Phone', value: user.phone || 'Không có', inline: true }, { name: 'Nitro', value: user.premium_type ? 'Có' : 'Không', inline: true });
                    await interaction.editReply({ embeds: [embed] });
                } catch (e) { await interaction.editReply('Lỗi: ' + e.message); }
                return;
            }
            if (modalId === 'statusModal') {
                const token = interaction.fields.getTextInputValue('tokenInput').trim(); await interaction.deferReply({ ephemeral: true });
                try {
                    const bn = await fetchLatestBuildNumber(), api = new DiscordApi(token, bn), user = await api.validateToken();
                    if (!user) { await interaction.editReply('Token không hợp lệ.'); return; }
                    const completer = new QuestAutocompleter(api, interaction.user.id, client, 'status');
                    const quests = await completer.fetchQuests();
                    if (!quests.length) { await interaction.editReply('Không có quest nào.'); return; }
                    let desc = '';
                    for (const q of quests) {
                        const completed = isCompleted(q) ? '<a:0295_whitetick:1511346285330960444>' : isEnrolled(q) ? '<a:emoji_16:1511386109484077198>' : '⬜';
                        desc += `${completed} **${escapeMarkdown(getQuestName(q))}** - ${getTaskType(q) || 'N/A'} (${getSecondsDone(q)}/${getSecondsNeeded(q)}s) - **${escapeMarkdown(getQuestReward(q))}**\n`;
                    }
                    await interaction.editReply({ embeds: [new EmbedBuilder().setTitle(`Quests của ${escapeMarkdown(user.username)}`).setDescription(truncate(desc, 4096)).setColor(0x5865F2)] });
                } catch (e) { await interaction.editReply('Lỗi: ' + e.message); }
                return;
            }
            if (modalId === 'getorbModal') {
                const rawTokens = interaction.fields.getTextInputValue('tokenInput').split(/\r?\n/).map(t => t.trim()).filter(Boolean);
                if (!rawTokens.length) return interaction.reply({ content: '❌ Chưa nhập token.', ephemeral: true });
                const token = rawTokens[0];
                await interaction.deferReply();
                try {
                    const bn = await fetchLatestBuildNumber(), api = new DiscordApi(token, bn), user = await api.validateToken();
                    if (!user) { await interaction.editReply('❌ Token không hợp lệ.'); return; }
                    const avatarUrl = user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png` : 'https://cdn.discordapp.com/embed/avatars/0.png';
                    const sessionId = `${interaction.id}_${Date.now()}`, completer = new QuestAutocompleter(api, interaction.user.id, client, sessionId, sessionId);
                    let quests = await completer.fetchQuests(); quests = await completer.autoAcceptQuests(quests);
                    const actionable = quests.filter(q => isEnrolled(q) && !isCompleted(q) && isCompletable(q));
                    if (!actionable.length) { await interaction.editReply(`❌ Token của **${escapeMarkdown(user.username)}** không có quest nào khả dụng.`); return; }
                    completer.quests = actionable.map(q => ({ id: q.id, name: escapeMarkdown(getQuestName(q)), reward: escapeMarkdown(getQuestReward(q)), type: getTaskType(q), needed: getSecondsNeeded(q) || 0, done: getSecondsDone(q) || 0, status: 'pending' }));
                    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`start_dashboard_${sessionId}`).setLabel('Bắt đầu farm').setStyle(ButtonStyle.Success));
                    let desc = ''; completer.quests.forEach(q => { desc += `<a:tim:1512996787072270336> **${q.name}** - **${q.reward}**\n`; });
                    const embed = new EmbedBuilder().setTitle('Orb Quest Dashboard').setColor(0x2F3136).setDescription(`Tài khoản: **${escapeMarkdown(user.username)}**\nTrạng thái: **Sẵn sàng**`).setThumbnail(avatarUrl).setImage(GIF_URL).addFields({ name: 'Danh sách Quest', value: truncateLinesSafe(desc, 1024) || 'Không có quest nào.' });
                    const dashMsg = await interaction.editReply({ embeds: [embed], components: [row] });
                    const timeoutId = setTimeout(async () => { const s = sessions.get(sessionId); if (s && !s.interval) { sessions.delete(sessionId); try { await dashMsg.delete(); } catch {} } }, 3600000);
                    sessions.set(sessionId, { interaction, dashMsg, interval: null, completers: [completer], usernames: [user.username], avatars: [avatarUrl], timeoutId, userId: interaction.user.id, isDeleted: false });
                } catch (e) { try { await interaction.editReply(`❌ Lỗi: ${e.message}`); } catch {} }
                return;
            }
            if (modalId === 'hypeModal') {
                const uid = interaction.user.id, houseId = hypeHouseMap.get(uid);
                if (!houseId) { await interaction.reply({ content: 'Phiên đã hết hạn.' }); return; }
                const userToken = interaction.fields.getTextInputValue('userToken').trim();
                if (userToken.length < 50) { await interaction.reply({ content: 'Token không hợp lệ!' }); return; }
                await interaction.deferReply({ ephemeral: true });
                try {
                    const res = await fetch('https://discord.com/api/v9/hypesquad/online', { method: 'POST', headers: { Authorization: userToken, 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' }, body: JSON.stringify({ house_id: houseId }) });
                    if (res.status === 204) await interaction.editReply(`<a:pnv_legittick:1511377324246040629> Đổi thành công sang **${['', 'Bravery', 'Brilliance', 'Balance'][houseId]}**!`);
                    else await interaction.editReply(`<a:overlove:1511378249136078992> Đổi thất bại (HTTP ${res.status}).`);
                } catch (e) { await interaction.editReply('Lỗi kết nối: ' + e.message); }
                hypeHouseMap.delete(uid); return;
            }
        }
    } catch (error) {
        console.error('❌ Unhandled interaction error:', error);
        try {
            if (interaction.replied || interaction.deferred) await interaction.editReply({ content: '❌ Đã xảy ra lỗi không mong muốn.' });
            else if (interaction.isRepliable()) await interaction.reply({ content: '❌ Đã xảy ra lỗi không mong muốn.', ephemeral: true });
        } catch {}
    }
});

// ============================================================
// PROCESS HANDLING & LOGIN
// ============================================================
process.on('unhandledRejection', (reason, promise) => { console.error('Unhandled Rejection at:', promise, 'reason:', reason); });
process.on('uncaughtException', error => { console.error('Uncaught Exception:', error); });
process.on('SIGTERM', () => {
    console.log('Received SIGTERM. Shutting down...');
    for (const c of streamSessions.values()) c.cancel();
    for (const conns of userConnections.values()) for (const c of conns) if (c.cancel) c.cancel();
    process.exit(0);
});

client.login(BOT_TOKEN);