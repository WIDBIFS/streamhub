const SUPABASE_URL = "https://srzyvxhmdrobxaeesgna.supabase.co";
const SUPABASE_KEY = "sb_publishable_f8kiErzZozUhnKy1Ml_emw_BGKeE5uf";
const STORAGE_KEY = "streamhub.channels.v1";
const platforms = ["Twitch", "Kick", "YouTube", "W.TV", "Gosh"];
let channels = loadLocalChannels();
let activePlatform = "all";
let remoteReady = false;
const channelStatuses = new Map();
let twitchCheckTimer = null;
let kickCheckTimer = null;
let youtubeCheckTimer = null;
let wtvCheckTimer = null;

const grid = document.getElementById("streamerGrid");
const emptyState = document.getElementById("emptyState");
const searchInput = document.getElementById("searchInput");
const dialog = document.getElementById("addDialog");
const form = document.getElementById("addForm");

function loadLocalChannels() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value.filter(item => item && item.name && item.url && platforms.includes(item.platform)) : [];
  } catch { return []; }
}
function saveLocalChannels() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(channels));
}
async function supabaseRequest(path, options = {}) {
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: "Bearer " + SUPABASE_KEY,
      "Content-Type": "application/json",
      ...options.headers
    }
  });
  const responseText = await response.text();
  if (!response.ok) throw new Error("Supabase: " + response.status + " " + responseText);
  if (!responseText.trim()) return null;
  return JSON.parse(responseText);
}
async function loadRemoteChannels() {
  try {
    const remote = await supabaseRequest("channels?select=id,name,url,platform&order=created_at.desc");
    remoteReady = true;
    const known = new Set(remote.map(item => item.url.toLowerCase()));
    const legacy = channels.filter(item => !known.has(item.url.toLowerCase()));
    if (legacy.length) {
      await supabaseRequest("channels?on_conflict=url", {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify(legacy.map(({ name, url, platform }) => ({ name, url, platform })))
      });
    }
    channels = await supabaseRequest("channels?select=id,name,url,platform&order=created_at.desc");
    localStorage.removeItem(STORAGE_KEY);
    document.getElementById("connectionLabel").textContent = "База подключена";
  } catch (error) {
    console.error(error);
    document.getElementById("connectionLabel").textContent = "База не настроена";
  }
  render();
  checkTwitchStatuses();
  checkKickStatuses();
  checkYouTubeStatuses();
  checkWTVStatuses();
}
async function deleteChannel(channel) {
  if (!confirm("Удалить канал «" + channel.name + "»? Он исчезнет из общей ленты для всех посетителей.")) return;
  try {
    if (remoteReady) {
      await supabaseRequest("channels?id=eq." + encodeURIComponent(channel.id), {
        method: "DELETE",
        headers: { Prefer: "return=minimal" }
      });
    }
    channels = channels.filter(item => String(item.id) !== String(channel.id));
    channelStatuses.delete(String(channel.id));
    if (!remoteReady) saveLocalChannels();
    render();
  } catch (error) {
    console.error("Channel delete failed:", error);
    alert("Не удалось удалить канал. Проверь разрешения DELETE в Supabase.");
  }
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
function render() {
  const query = searchInput.value.trim().toLocaleLowerCase("ru");
  const visible = channels.filter(channel =>
    (activePlatform === "all" || channel.platform === activePlatform) &&
    (channel.name.toLocaleLowerCase("ru").includes(query) || channel.platform.toLocaleLowerCase("ru").includes(query))
  );
  grid.replaceChildren();
  visible.forEach(channel => {
    const card = document.createElement("article");
    card.className = "streamer-card";
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = channel.name.trim().slice(0, 1).toLocaleUpperCase("ru");
    const info = document.createElement("div");
    info.className = "streamer-info";
    const name = document.createElement("div");
    name.className = "streamer-name";
    name.textContent = channel.name;
    const platform = document.createElement("div");
    platform.className = "streamer-platform";
    platform.textContent = channel.platform;
    info.append(name, platform);
    const status = document.createElement("span");
    status.className = "streamer-status";
    const channelStatus = channelStatuses.get(String(channel.id));
    if (["Twitch", "Kick", "YouTube", "W.TV"].includes(channel.platform)) {
      status.textContent = channelStatus === "online" ? "В эфире"
        : channelStatus === "offline" ? "Не в эфире"
        : channelStatus === "error" ? "Ошибка проверки"
        : "Проверяется…";
      status.dataset.status = channelStatus || "checking";
    } else {
      status.textContent = "Не проверяется";
      status.dataset.status = "unsupported";
    }
    const actions = document.createElement("div");
    actions.className = "streamer-actions";
    const link = document.createElement("a");
    link.className = "open-link";
    link.href = channel.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Открыть";
    link.setAttribute("aria-label", "Открыть канал " + channel.name);
    const remove = document.createElement("button");
    remove.className = "icon-button delete-channel";
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Удалить канал";
    remove.setAttribute("aria-label", "Удалить канал " + channel.name);
    remove.addEventListener("click", () => deleteChannel(channel));
    actions.append(link, remove);
    card.append(avatar, info, status, actions);
    grid.append(card);
  });
  document.getElementById("totalCount").textContent = channels.length;
  document.getElementById("onlineCount").textContent = channels.filter(channel => ["Twitch", "Kick", "YouTube", "W.TV"].includes(channel.platform) && channelStatuses.get(String(channel.id)) === "online").length;
  document.getElementById("resultsLabel").textContent = visible.length + (visible.length === 1 ? " канал" : visible.length < 5 ? " канала" : " каналов");
  emptyState.classList.toggle("hidden", visible.length > 0);
  document.getElementById("emptyTitle").textContent = channels.length && !visible.length ? "Ничего не найдено" : "Здесь пока пусто";
  document.getElementById("emptyDescription").textContent = channels.length && !visible.length ? "Попробуй изменить запрос или выбрать другую платформу." : "Добавь первого стримера — соберём все каналы в одной ленте.";
  document.getElementById("emptyAddButton").classList.toggle("hidden", channels.length > 0 && !visible.length);
}
function getTwitchLogin(channel) {
  try {
    const url = new URL(channel.url);
    if (!/(^|\.)twitch\.tv$/i.test(url.hostname)) return null;
    return url.pathname.split("/").filter(Boolean)[0]?.toLowerCase() || null;
  } catch {
    return null;
  }
}

async function checkTwitchChannel(channel) {
  const login = getTwitchLogin(channel);
  const id = String(channel.id);
  if (!login) {
    channelStatuses.set(id, "error");
    return;
  }

  try {
    const endpoint = "https://decapi.me/twitch/uptime/" + encodeURIComponent(login)
      + "?offline_msg=STREAMHUB_OFFLINE";
    const response = await fetch(endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const result = (await response.text()).trim();
    if (!result || /error|bad request|not found/i.test(result)) throw new Error(result || "Пустой ответ");
    channelStatuses.set(id, /STREAMHUB_OFFLINE| is offline|offline/i.test(result) ? "offline" : "online");
  } catch (error) {
    console.error("Twitch status check failed:", login, error);
    channelStatuses.set(id, "error");
  }
}

async function checkTwitchStatuses() {
  const twitchChannels = channels.filter(channel => channel.platform === "Twitch");
  await Promise.all(twitchChannels.map(checkTwitchChannel));
  render();
  if (!twitchCheckTimer) twitchCheckTimer = setInterval(checkTwitchStatuses, 60000);
}

function getKickSlug(channel) {
  try {
    const url = new URL(channel.url);
    if (!["kick.com", "www.kick.com"].includes(url.hostname.toLowerCase())) return null;
    return url.pathname.split("/").filter(Boolean)[0]?.toLowerCase() || null;
  } catch {
    return null;
  }
}

async function checkKickStatuses() {
  const kickChannels = channels.filter(channel => channel.platform === "Kick");
  const groups = [];
  for (let i = 0; i < kickChannels.length; i += 50) groups.push(kickChannels.slice(i, i + 50));

  for (const group of groups) {
    const entries = group.map(channel => ({ channel, slug: getKickSlug(channel) }));
    entries.forEach(({ channel, slug }) => {
      if (!slug) channelStatuses.set(String(channel.id), "error");
      else channelStatuses.set(String(channel.id), "checking");
    });
    const valid = entries.filter(item => item.slug);
    if (!valid.length) continue;

    try {
      const response = await fetch(KICK_FUNCTION_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_KEY,
          Authorization: "Bearer " + SUPABASE_KEY
        },
        body: JSON.stringify({ action: "check_statuses", slugs: valid.map(item => item.slug) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Kick status request failed");
      for (const item of valid) {
        const status = result.statuses?.[item.slug];
        channelStatuses.set(String(item.channel.id), status === "online" ? "online" : status === "offline" ? "offline" : "error");
      }
    } catch (error) {
      console.error("Kick status check failed:", error);
      valid.forEach(item => channelStatuses.set(String(item.channel.id), "error"));
    }
  }
  render();
  if (!kickCheckTimer) kickCheckTimer = setInterval(checkKickStatuses, 60000);
}

function isYouTubeChannelUrl(value) {
  try {
    const url = new URL(value);
    const path = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
    const parts = path.split("/").filter(Boolean);
    return ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname.toLowerCase())
      && (parts.length === 1 && parts[0].startsWith("@") || parts.length === 2 && ["channel", "c", "user"].includes(parts[0]));
  } catch {
    return false;
  }
}

async function checkYouTubeStatuses() {
  const youtubeChannels = channels.filter(channel => channel.platform === "YouTube");
  const valid = youtubeChannels.filter(channel => isYouTubeChannelUrl(channel.url));
  youtubeChannels.filter(channel => !isYouTubeChannelUrl(channel.url))
    .forEach(channel => channelStatuses.set(String(channel.id), "error"));
  valid.forEach(channel => channelStatuses.set(String(channel.id), "checking"));
  if (valid.length) {
    try {
      const response = await fetch(KICK_FUNCTION_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_KEY,
          Authorization: "Bearer " + SUPABASE_KEY
        },
        body: JSON.stringify({ action: "check_youtube_statuses", urls: valid.map(channel => channel.url) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "YouTube status request failed");
      for (const channel of valid) {
        const status = result.statuses?.[channel.url];
        channelStatuses.set(String(channel.id), status === "online" ? "online" : status === "offline" ? "offline" : "error");
      }
    } catch (error) {
      console.error("YouTube status check failed:", error);
      valid.forEach(channel => channelStatuses.set(String(channel.id), "error"));
    }
  }
  render();
  if (!youtubeCheckTimer) youtubeCheckTimer = setInterval(checkYouTubeStatuses, 60000);
}

function openDialog() {
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}
function closeDialog() { dialog.close(); }
document.getElementById("addButton").addEventListener("click", openDialog);
document.getElementById("emptyAddButton").addEventListener("click", openDialog);
document.getElementById("closeDialog").addEventListener("click", closeDialog);
document.getElementById("cancelDialog").addEventListener("click", closeDialog);
searchInput.addEventListener("input", render);
document.getElementById("filters").addEventListener("click", event => {
  const button = event.target.closest("[data-platform]");
  if (!button) return;
  activePlatform = button.dataset.platform;
  document.querySelectorAll(".filter").forEach(item => item.classList.toggle("active", item === button));
  render();
});
function detectChannel(value) {
  const safe = safeUrl(value);
  if (!safe) return null;
  const parsed = new URL(safe);
  const host = parsed.hostname.toLowerCase().replace(/^www\\./, "");
  const parts = parsed.pathname.split("/").filter(Boolean);
  let platform = null;
  let name = "";

  if (host === "twitch.tv") {
    platform = "Twitch";
    name = parts[0] || "";
  } else if (host === "kick.com") {
    platform = "Kick";
    name = parts[0] || "";
  } else if (["youtube.com", "m.youtube.com", "youtu.be"].includes(host)) {
    if (host === "youtu.be") return null;
    platform = "YouTube";
    if (parts[0]?.startsWith("@")) name = parts[0].slice(1);
    else if (["channel", "c", "user"].includes((parts[0] || "").toLowerCase())) name = parts[1] || "";
    else return null;
  } else if (host === "w.tv") {
    platform = "W.TV";
    name = parts[0] || "";
    if (["channel", "channels"].includes(name.toLowerCase())) name = parts[1] || "";
    if (name.startsWith("@")) name = name.slice(1);
  } else if (["gosh.tv", "gosh.com"].includes(host)) {
    platform = "Gosh";
    name = parts[0] || "";
  }

  if (!platform || !platforms.includes(platform) || !name) return null;
  if (platform === "YouTube" && !/^(?:[a-zA-Z0-9_-]{2,}|UC[a-zA-Z0-9_-]{20,})$/.test(name)) return null;
  if (!/^[a-zA-Z0-9_.-]{1,60}$/.test(name)) return null;
  return { url: safe, platform, name };
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const urlInput = document.getElementById("streamerUrl");
  const urlValue = String(new FormData(form).get("url") || "").trim();
  const detected = detectChannel(urlValue);
  if (!detected) {
    urlInput.setCustomValidity("Не удалось определить платформу или логин по этой ссылке.");
    urlInput.reportValidity();
    return;
  }
  const { name, url, platform } = detected;
  if (channels.some(item => item.url.toLowerCase() === url.toLowerCase())) {
    urlInput.setCustomValidity("Этот канал уже добавлен.");
    urlInput.reportValidity();
    return;
  }
  urlInput.setCustomValidity("");
  const channel = { id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()), name, url, platform };
  if (remoteReady) {
    try {
      await supabaseRequest("channels?on_conflict=url", {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify([{ name, url, platform }])
      });
      channels = await supabaseRequest("channels?select=id,name,url,platform&order=created_at.desc");
    } catch (error) {
      console.error(error);
      alert("Не удалось сохранить канал в общей базе. Проверь настройки Supabase.");
      return;
    }
  } else {
    channels.push(channel);
    saveLocalChannels();
  }
  form.reset();
  closeDialog();
  activePlatform = "all";
  document.querySelectorAll(".filter").forEach(item => item.classList.toggle("active", item.dataset.platform === "all"));
  render();
  checkTwitchStatuses();
  checkKickStatuses();
  checkYouTubeStatuses();
  checkWTVStatuses();
});
document.getElementById("streamerUrl").addEventListener("input", event => event.target.setCustomValidity(""));
document.getElementById("notificationsButton").addEventListener("click", async () => {
  const label = document.getElementById("notificationsLabel");
  if (!("Notification" in window)) { label.textContent = "Не поддерживаются"; return; }
  if (Notification.permission === "granted") { label.textContent = "Уведомления включены"; return; }
  if (Notification.permission === "denied") { label.textContent = "Разреши в настройках браузера"; return; }
  const permission = await Notification.requestPermission();
  label.textContent = permission === "granted" ? "Уведомления включены" : "Уведомления выключены";
});

const WTV_FUNCTION_URL = SUPABASE_URL + "/functions/v1/wtv-status";

function getWTVSlug(channel) {
  try {
    const url = new URL(channel.url);
    if (!["w.tv", "www.w.tv"].includes(url.hostname.toLowerCase())) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    let slug = parts[0] || "";
    if (["channel", "channels"].includes(slug.toLowerCase())) slug = parts[1] || "";
    if (slug.startsWith("@")) slug = slug.slice(1);
    return /^[a-zA-Z0-9_-]{1,60}$/.test(slug) ? slug.toLowerCase() : null;
  } catch { return null; }
}

async function checkWTVStatuses() {
  const wtvChannels = channels.filter(channel => channel.platform === "W.TV");
  const entries = wtvChannels.map(channel => ({ channel, slug: getWTVSlug(channel) }));
  entries.forEach(({ channel, slug }) => channelStatuses.set(String(channel.id), slug ? "checking" : "error"));
  const valid = entries.filter(item => item.slug);
  for (let i = 0; i < valid.length; i += 50) {
    const group = valid.slice(i, i + 50);
    try {
      const response = await fetch(WTV_FUNCTION_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_KEY,
          Authorization: "Bearer " + SUPABASE_KEY
        },
        body: JSON.stringify({ slugs: group.map(item => item.slug) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "w.tv status request failed");
      for (const item of group) {
        const status = result.statuses?.[item.slug];
        channelStatuses.set(String(item.channel.id), status === "online" ? "online" : status === "offline" ? "offline" : "error");
      }
    } catch (error) {
      console.error("w.tv status check failed:", error);
      group.forEach(item => channelStatuses.set(String(item.channel.id), "error"));
    }
  }
  render();
  if (!wtvCheckTimer) wtvCheckTimer = setInterval(checkWTVStatuses, 60000);
}

const KICK_CLIENT_ID = "01MAQ75M64GPGBTX4G2XVPT0FC";
const KICK_REDIRECT_URI = "https://widbifs.github.io/streamhub/";
const KICK_AUTH_URL = "https://id.kick.com/oauth/authorize";
const KICK_FUNCTION_URL = SUPABASE_URL + "/functions/v1/kick-auth";
const KICK_PROFILE_KEY = "streamhub.kick.profile.v1";
const kickLoginButton = document.getElementById("kickLoginButton");
const kickLogoutButton = document.getElementById("kickLogoutButton");
const kickProfile = document.getElementById("kickProfile");

function base64Url(bytes) {
  let binary = "";
  bytes.forEach(byte => binary += String.fromCharCode(byte));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function randomString(length = 64) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return base64Url(bytes);
}
async function sha256Base64Url(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return base64Url(new Uint8Array(digest));
}
function renderKickProfile() {
  let profile = null;
  try { profile = JSON.parse(localStorage.getItem(KICK_PROFILE_KEY) || "null"); } catch {}
  kickLoginButton.classList.toggle("hidden", !!profile);
  kickLogoutButton.classList.toggle("hidden", !profile);
  kickProfile.classList.toggle("hidden", !profile);
  kickProfile.replaceChildren();
  if (profile) {
    if (profile.profile_picture) {
      const img = document.createElement("img");
      img.className = "kick-avatar";
      img.src = profile.profile_picture;
      img.alt = "";
      kickProfile.append(img);
    }
    kickProfile.append(document.createTextNode(profile.name || "Kick"));
    kickProfile.title = profile.name || "Kick";
  }
}
async function startKickLogin() {
  const verifier = randomString(64);
  const state = randomString(32);
  const challenge = await sha256Base64Url(verifier);
  sessionStorage.setItem("streamhub.kick.verifier", verifier);
  sessionStorage.setItem("streamhub.kick.state", state);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: KICK_CLIENT_ID,
    redirect_uri: KICK_REDIRECT_URI,
    scope: "user:read",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state
  });
  location.href = KICK_AUTH_URL + "?" + params.toString();
}
async function finishKickLogin() {
  const params = new URLSearchParams(location.search);
  const code = params.get("code");
  if (!code) return;
  const state = params.get("state");
  const expectedState = sessionStorage.getItem("streamhub.kick.state");
  const verifier = sessionStorage.getItem("streamhub.kick.verifier");
  history.replaceState({}, document.title, location.pathname);
  sessionStorage.removeItem("streamhub.kick.state");
  sessionStorage.removeItem("streamhub.kick.verifier");
  if (!state || state !== expectedState || !verifier) {
    alert("Не удалось подтвердить авторизацию Kick. Попробуй войти ещё раз.");
    return;
  }
  kickLoginButton.disabled = true;
  kickLoginButton.textContent = "Подключение…";
  try {
    const response = await fetch(KICK_FUNCTION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_KEY,
        Authorization: "Bearer " + SUPABASE_KEY
      },
      body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: KICK_REDIRECT_URI })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Ошибка авторизации");
    localStorage.setItem(KICK_PROFILE_KEY, JSON.stringify(result.user));
    renderKickProfile();
  } catch (error) {
    console.error(error);
    alert("Ошибка входа через Kick: " + error.message);
  } finally {
    kickLoginButton.disabled = false;
    kickLoginButton.textContent = "Войти через Kick";
  }
}
kickLoginButton.addEventListener("click", () => startKickLogin().catch(error => alert("Не удалось начать вход: " + error.message)));
kickLogoutButton.addEventListener("click", () => {
  localStorage.removeItem(KICK_PROFILE_KEY);
  renderKickProfile();
});
renderKickProfile();

finishKickLogin();
render();
loadRemoteChannels();
