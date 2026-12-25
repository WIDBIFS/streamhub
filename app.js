const SUPABASE_URL = "https://srzyvxhmdrobxaeesgna.supabase.co";
const SUPABASE_KEY = "sb_publishable_f8kiErzZozUhnKy1Ml_emw_BGKeE5uf";
const platforms = ["Twitch", "Kick", "YouTube", "W.TV"];
let channels = [];
let activePlatform = "all";
let remoteReady = false;
const lastConfirmedStatuses = new Map();
function sendStreamOnlineNotification(channel) {
  if (!channel || !("Notification" in window) || Notification.permission !== "granted") return;
  const notification = new Notification(channel.name + " вышел в эфир", {
    body: channel.platform + " — стрим начался",
    icon: channelAvatars.get(channel.url) || undefined,
    tag: "streamhub-" + channel.id,
    renotify: false
  });
  notification.onclick = () => {
    window.focus();
    window.open(channel.url, "_blank", "noopener,noreferrer");
    notification.close();
  };
}
const channelStatuses = new Proxy(new Map(), {
  get(target, property) {
    if (property === "set") return (id, status) => {
      const key = String(id);
      if (status === "online" || status === "offline") {
        const previous = lastConfirmedStatuses.get(key);
        if (previous === "offline" && status === "online") {
          sendStreamOnlineNotification(channels.find(channel => String(channel.id) === key));
        }
        lastConfirmedStatuses.set(key, status);
      }
      target.set(key, status);
      return channelStatuses;
    };
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  }
});
const channelAvatars = new Map();
let twitchCheckTimer = null;
let kickCheckTimer = null;
let youtubeCheckTimer = null;
let wtvCheckTimer = null;

const grid = document.getElementById("streamerGrid");
const emptyState = document.getElementById("emptyState");
const searchInput = document.getElementById("searchInput");
const dialog = document.getElementById("addDialog");
const form = document.getElementById("addForm");

async function kickApi(action, payload = {}) {
  let session = null;
  try { session = JSON.parse(localStorage.getItem(KICK_SESSION_KEY) || "null"); } catch {}
  if (!session?.access_token) throw new Error("Войди через Kick, чтобы работать со своим списком.");
  const send = token => fetch(KICK_FUNCTION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + token },
    body: JSON.stringify({ action, ...payload })
  });
  let response = await send(session.access_token);
  if (response.status === 401 && session.refresh_token) {
    const refreshResponse = await fetch(KICK_FUNCTION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + SUPABASE_KEY },
      body: JSON.stringify({ action: "refresh_kick_token", refresh_token: session.refresh_token })
    });
    const refreshed = await refreshResponse.json();
    if (!refreshResponse.ok) {
      localStorage.removeItem(KICK_SESSION_KEY);
      localStorage.removeItem(KICK_PROFILE_KEY);
      channels = [];
      remoteReady = false;
      renderKickProfile();
      render();
      throw new Error("Сессия Kick истекла. Войди снова.");
    }
    session = { access_token: refreshed.access_token, refresh_token: refreshed.refresh_token, expires_at: Date.now() + (refreshed.expires_in || 3600) * 1000 };
    localStorage.setItem(KICK_SESSION_KEY, JSON.stringify(session));
    localStorage.setItem(KICK_PROFILE_KEY, JSON.stringify(refreshed.user));
    renderKickProfile();
    response = await send(session.access_token);
  }
  if (response.status === 401) {
    localStorage.removeItem(KICK_SESSION_KEY);
    localStorage.removeItem(KICK_PROFILE_KEY);
    channels = [];
    remoteReady = false;
    renderKickProfile();
    render();
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Ошибка запроса");
  return result;
}
async function loadChannelAvatars() {
  const targets = channels.filter(channel => ["Kick", "YouTube", "W.TV"].includes(channel.platform));
  if (!targets.length) return;
  try {
    const response = await fetch(KICK_FUNCTION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + SUPABASE_KEY },
      body: JSON.stringify({ action: "channel_avatars", channels: targets.map(channel => ({ url: channel.url, platform: channel.platform })) })
    });
    if (!response.ok) throw new Error("Avatar lookup failed: " + response.status);
    const result = await response.json();
    for (const [url, picture] of Object.entries(result.avatars || {})) {
      if (typeof picture === "string" && picture.startsWith("https://")) channelAvatars.set(url, picture);
    }
    render();
  } catch (error) {
    console.error("Channel avatar lookup failed:", error);
  }
}

async function loadRemoteChannels() {
  const session = (() => { try { return JSON.parse(localStorage.getItem(KICK_SESSION_KEY) || "null"); } catch { return null; } })();
  if (!session?.access_token) {
    channels = [];
    remoteReady = false;
    render();
    return;
  }
  try {
    const result = await kickApi("channels_list");
    channels = Array.isArray(result.channels) ? result.channels : [];
    remoteReady = true;
  } catch (error) {
    console.error(error);
    channels = [];
    remoteReady = false;
  }
  render();
  loadChannelAvatars();
  checkTwitchStatuses();
  checkKickStatuses();
  checkYouTubeStatuses();
  checkWTVStatuses();
}
async function deleteChannel(channel) {
  if (!confirm("Удалить канал «" + channel.name + "» из твоего списка?")) return;
  try {
    await kickApi("channels_delete", { id: String(channel.id) });
    channels = channels.filter(item => String(item.id) !== String(channel.id));
    channelStatuses.delete(String(channel.id));
    render();
  } catch (error) {
    console.error("Channel delete failed:", error);
    alert("Не удалось удалить канал: " + error.message);
  }
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
async function loadPublicStats() {
  try {
    const response = await fetch(KICK_FUNCTION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: "Bearer " + SUPABASE_KEY },
      body: JSON.stringify({ action: "public_stats" })
    });
    if (!response.ok) throw new Error("Stats request failed: " + response.status);
    const result = await response.json();
    document.getElementById("userCount").textContent = Number.isFinite(result.users) ? result.users : "—";
  } catch (error) {
    console.error("Public user stats failed:", error);
    document.getElementById("userCount").textContent = "—";
  }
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
    const avatarImage = document.createElement("img");
    avatarImage.className = "avatar-image";
    avatarImage.alt = "";
    avatarImage.loading = "lazy";
    const avatarSlug = channel.name.trim();
    const avatarProviders = { Twitch: "twitch", Kick: "kick", YouTube: "youtube", "W.TV": "wtv" };
    const provider = avatarProviders[channel.platform];
    const platformDomains = { Twitch: "twitch.tv", Kick: "kick.com", YouTube: "youtube.com", "W.TV": "w.tv" };
    avatarImage.src = channelAvatars.get(channel.url) || ("https://unavatar.io/" + provider + "/" + encodeURIComponent(avatarSlug));
    avatarImage.onerror = () => {
      avatarImage.remove();
      const marks = {
        Twitch: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 2 1 6v15h5v3h3l3-3h4l7-7V2H3zm18 11-4 4h-5l-3 3v-3H5V4h16v9zM10 7h2v5h-2zm5 0h2v5h-2z"/></svg>',
        Kick: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#53fc18" d="M4 3h6v6h2V6h3V3h5v6h-3v3h-3v3h3v3h3v3h-6v-3h-2v3H6V3z"/></svg>',
        YouTube: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#ff0033" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z"/></svg>',
        "W.TV": '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 5h4l2 9 2.3-7h3.4l2.3 7 2-9h4l-3.8 14h-4L12 12l-2.2 7h-4L2 5z"/></svg>'
      };
      avatar.innerHTML = marks[channel.platform] || "";
      avatar.classList.add("platform-avatar");
    };
    avatar.append(avatarImage);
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
    const displayedStatus = channelStatus === "checking"
      ? lastConfirmedStatuses.get(String(channel.id))
      : channelStatus;
    if (["Twitch", "Kick", "YouTube", "W.TV"].includes(channel.platform)) {
      status.textContent = displayedStatus === "online" ? "В эфире"
        : displayedStatus === "offline" ? "Не в эфире"
        : displayedStatus === "error" ? "Ошибка проверки"
        : "Не проверяется";
      status.dataset.status = displayedStatus || "unsupported";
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
    if (["Twitch", "Kick"].includes(channel.platform)) {
      const multiAdd = document.createElement("button");
      multiAdd.className = "icon-button multi-add";
      multiAdd.type = "button";
      multiAdd.textContent = multiStreamIds.includes(String(channel.id)) ? "✓" : "+";
      multiAdd.title = multiStreamIds.includes(String(channel.id)) ? "Убрать из мультистрима" : "Добавить в мультистрим";
      multiAdd.setAttribute("aria-label", multiAdd.title + ": " + channel.name);
      multiAdd.addEventListener("click", () => toggleMultiStream(channel));
      actions.append(link, multiAdd, remove);
    } else {
      actions.append(link, remove);
    }
    card.append(avatar, info, status, actions);
    grid.append(card);
  });
  document.getElementById("totalCount").textContent = channels.length;
  document.getElementById("onlineCount").textContent = channels.filter(channel => {
    if (!["Twitch", "Kick", "YouTube", "W.TV"].includes(channel.platform)) return false;
    const id = String(channel.id);
    const currentStatus = channelStatuses.get(id);
    const displayedStatus = currentStatus === "checking" ? lastConfirmedStatuses.get(id) : currentStatus;
    return displayedStatus === "online";
  }).length;
  document.getElementById("resultsLabel").textContent = visible.length + (visible.length === 1 ? " канал" : visible.length < 5 ? " канала" : " каналов");
  emptyState.classList.toggle("hidden", visible.length > 0);
  renderMultiStream();
  document.getElementById("emptyTitle").textContent = channels.length && !visible.length ? "Ничего не найдено" : "Здесь пока пусто";
  document.getElementById("emptyDescription").textContent = channels.length && !visible.length ? "Попробуй изменить запрос или выбрать другую платформу." : "Добавь первого стримера — соберём все каналы в одной ленте.";
  const loggedIn = !!localStorage.getItem("streamhub.kick.session.v1");
  document.getElementById("addButton").classList.toggle("hidden", !loggedIn);
  document.getElementById("emptyAddButton").classList.toggle("hidden", !loggedIn || (channels.length > 0 && !visible.length));
  if (!loggedIn) document.getElementById("emptyDescription").textContent = "Войди через Kick — твой личный список стримеров будет доступен только в твоём аккаунте.";
}
const MULTI_STREAM_KEY = "streamhub.multistream.v1";
let multiStreamIds = [];
try { multiStreamIds = JSON.parse(localStorage.getItem(MULTI_STREAM_KEY) || "[]"); } catch {}
function saveMultiStream() {
  localStorage.setItem(MULTI_STREAM_KEY, JSON.stringify(multiStreamIds));
}
function toggleMultiStream(channel) {
  const id = String(channel.id);
  multiStreamIds = multiStreamIds.includes(id)
    ? multiStreamIds.filter(item => item !== id)
    : [...multiStreamIds, id];
  saveMultiStream();
  render();
  renderMultiStream();
}
function youtubeChannelId(channel) {
  try {
    const url = new URL(channel.url);
    const parts = url.pathname.split("/").filter(Boolean);
    return parts[0] === "channel" && /^UC[a-zA-Z0-9_-]{20,}$/.test(parts[1] || "") ? parts[1] : null;
  } catch { return null; }
}
function getMultiEmbed(channel) {
  try {
    const url = new URL(channel.url);
    const host = url.hostname.toLowerCase().replace(/^www\\./, "");
    const slug = url.pathname.split("/").filter(Boolean)[0];
    if (channel.platform === "Twitch" && host.endsWith("twitch.tv") && slug) {
      return "https://player.twitch.tv/?channel=" + encodeURIComponent(slug) + "&parent=" + encodeURIComponent(location.hostname) + "&autoplay=true&muted=true";
    }
    if (channel.platform === "Kick" && host.endsWith("kick.com") && slug) {
      return "https://player.kick.com/" + encodeURIComponent(slug) + "?muted=true";
    }
    if (channel.platform === "YouTube") {
      const id = youtubeChannelId(channel);
      if (id) return "https://www.youtube.com/embed/live_stream?channel=" + encodeURIComponent(id);
    }
  } catch {}
  return null;
}
function renderMultiStream() {
  const root = document.getElementById("multiStreamGrid");
  const count = document.getElementById("multiStreamCount");
  if (!root || !count) return;
  const selected = multiStreamIds.map(id => channels.find(channel => String(channel.id) === id)).filter(Boolean);
  count.textContent = selected.length + (selected.length === 1 ? " стрим" : selected.length < 5 ? " стрима" : " стримов");
  const renderedIds = Array.from(root.children, card => card.dataset.channelId);
  const selectedIds = selected.map(channel => String(channel.id));
  if (renderedIds.length === selectedIds.length && renderedIds.every((id, index) => id === selectedIds[index])) {
    document.getElementById("multiStreamEmpty").classList.toggle("hidden", selected.length > 0);
    root.classList.toggle("hidden", selected.length === 0);
    return;
  }
  root.replaceChildren();
  selected.forEach(channel => {
    const card = document.createElement("article");
    card.className = "multi-stream-card";
    card.dataset.channelId = String(channel.id);
    card.draggable = true;
    card.addEventListener("dragstart", event => {
      event.dataTransfer.setData("text/plain", String(channel.id));
      event.dataTransfer.effectAllowed = "move";
      card.classList.add("dragging");
    });
    card.addEventListener("dragend", () => card.classList.remove("dragging"));
    card.addEventListener("dragover", event => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; });
    card.addEventListener("drop", event => {
      event.preventDefault();
      const draggedId = event.dataTransfer.getData("text/plain");
      const from = multiStreamIds.indexOf(draggedId);
      const to = multiStreamIds.indexOf(String(channel.id));
      if (from < 0 || to < 0 || from === to) return;
      const reordered = [...multiStreamIds];
      reordered.splice(from, 1);
      reordered.splice(to, 0, draggedId);
      multiStreamIds = reordered;
      saveMultiStream();
      renderMultiStream();
    });
    const head = document.createElement("div");
    head.className = "multi-stream-head";
    const title = document.createElement("span");
    title.textContent = channel.name + " · " + channel.platform;
    const actions = document.createElement("div");
    actions.className = "multi-stream-actions";
    const open = document.createElement("a");
    open.className = "open-link";
    open.href = channel.url;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = "Открыть";
    const remove = document.createElement("button");
    remove.className = "icon-button";
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Убрать из мультистрима";
    remove.addEventListener("click", () => toggleMultiStream(channel));
    actions.append(open, remove);
    head.append(title, actions);
    card.append(head);
    const embed = getMultiEmbed(channel);
    if (embed) {
      const player = document.createElement("div");
      player.className = "multi-stream-player" + (channel.platform === "Kick" ? " kick-player" : "");
      const frame = document.createElement("iframe");
      frame.src = embed;
      frame.title = "Стрим " + channel.name;
      frame.allow = "autoplay; fullscreen; picture-in-picture; encrypted-media";
      frame.allowFullscreen = true;
      frame.loading = "lazy";
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      if (channel.platform === "Kick") {
        frame.className = "kick-player-frame";
        const resizeKickPlayer = () => {
          const scale = player.clientWidth / 769;
          frame.style.transform = "scale(" + scale + ")";
        };
        const observer = new ResizeObserver(resizeKickPlayer);
        observer.observe(player);
        resizeKickPlayer();
      }
      player.append(frame);
      card.append(player);
    } else {
      const unavailable = document.createElement("div");
      unavailable.className = "multi-stream-unavailable";
      unavailable.textContent = channel.platform === "YouTube"
        ? "Для встраивания YouTube нужен URL канала формата youtube.com/channel/UC…"
        : "Эта платформа не предоставляет совместимый встроенный плеер.";
      card.append(unavailable);
    }
    root.append(card);
  });
  document.getElementById("multiStreamEmpty").classList.toggle("hidden", selected.length > 0);
  root.classList.toggle("hidden", selected.length === 0);
}
function setActiveView(view) {
  const multi = view === "multi";
  document.body.classList.toggle("multi-view", multi);
  document.getElementById("directory").classList.toggle("hidden", multi);
  document.getElementById("multiStreamSection").classList.toggle("hidden", !multi);
  document.querySelectorAll("[data-view]").forEach(button => button.classList.toggle("active", button.dataset.view === view));
  if (multi) renderMultiStream();
}
document.querySelectorAll("[data-view]").forEach(button => button.addEventListener("click", () => setActiveView(button.dataset.view)));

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
  if (!localStorage.getItem(KICK_SESSION_KEY)) {
    alert("Сначала войди через Kick.");
    return;
  }
  try {
    await kickApi("channels_add", { name, url, platform });
    await loadRemoteChannels();
  } catch (error) {
    console.error(error);
    alert("Не удалось сохранить канал: " + error.message);
    return;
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
async function updateNotificationsLabel() {
  const label = document.getElementById("notificationsLabel");
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    label.textContent = "Включить уведомления";
    return;
  }
  if (Notification.permission === "denied") {
    label.textContent = "Разреши уведомления в браузере";
    return;
  }
  if (Notification.permission !== "granted") {
    label.textContent = "Включить уведомления";
    return;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration("./");
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    label.textContent = subscription ? "Уведомления включены" : "Включить уведомления";
  } catch {
    label.textContent = "Включить уведомления";
  }
}
const PUSH_FUNCTION_URL = SUPABASE_URL + "/functions/v1/streamhub-push";
const VAPID_PUBLIC_KEY = "BPtfbscRlYapKXWStNIl7L6XerypeKOmqBXbE5juPz5XjYDc4lKTindOFnsdZUyZu28B2u_22x1diGPN6NF8_LU";
function urlBase64ToUint8Array(value) {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
}
async function enablePushNotifications() {
  const label = document.getElementById("notificationsLabel");
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    label.textContent = "Push не поддерживается";
    return;
  }
  if (Notification.permission === "denied") {
    label.textContent = "Разреши уведомления в браузере";
    return;
  }
  const session = (() => { try { return JSON.parse(localStorage.getItem(KICK_SESSION_KEY) || "null"); } catch { return null; } })();
  if (!session?.access_token) {
    label.textContent = "Сначала войди через Kick";
    return;
  }
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") {
    label.textContent = "Уведомления выключены";
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    const response = await fetch(PUSH_FUNCTION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_KEY,
        Authorization: "Bearer " + session.access_token
      },
      body: JSON.stringify({ action: "subscribe", subscription: subscription.toJSON() })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось сохранить Push-подписку");
    label.textContent = "Уведомления включены";
  } catch (error) {
    console.error("Push subscription failed:", error);
    label.textContent = "Ошибка Push: " + error.message;
  }
}
document.getElementById("notificationsButton").addEventListener("click", enablePushNotifications);
updateNotificationsLabel();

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
loadPublicStats();
const KICK_PROFILE_KEY = "streamhub.kick.profile.v1";
const KICK_SESSION_KEY = "streamhub.kick.session.v1";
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
  let session = null;
  try { profile = JSON.parse(localStorage.getItem(KICK_PROFILE_KEY) || "null"); } catch {}
  try { session = JSON.parse(localStorage.getItem(KICK_SESSION_KEY) || "null"); } catch {}
  if (!session?.access_token) profile = null;
  kickLoginButton.classList.toggle("hidden", !!profile);
  kickLogoutButton.classList.toggle("hidden", !profile);
  kickProfile.classList.toggle("hidden", !profile);
  document.getElementById("notificationsButton").classList.toggle("hidden", !profile);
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
    localStorage.setItem(KICK_SESSION_KEY, JSON.stringify({
      access_token: result.access_token,
      refresh_token: result.refresh_token,
      expires_at: Date.now() + (result.expires_in || 3600) * 1000
    }));
    renderKickProfile();
    await loadRemoteChannels();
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
  localStorage.removeItem(KICK_SESSION_KEY);
  channels = [];
  remoteReady = false;
  channelStatuses.clear();
  renderKickProfile();
  render();
});
renderKickProfile();

finishKickLogin();
render();
loadRemoteChannels();
