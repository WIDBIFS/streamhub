const STORAGE_KEY = "streamhub.channels.v1";
const platforms = ["Twitch", "Kick", "YouTube", "W.TV", "Gosh"];
let channels = loadChannels();
let activePlatform = "all";

const grid = document.getElementById("streamerGrid");
const emptyState = document.getElementById("emptyState");
const searchInput = document.getElementById("searchInput");
const dialog = document.getElementById("addDialog");
const form = document.getElementById("addForm");

function loadChannels() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value.filter(item => item && item.name && item.url && platforms.includes(item.platform)) : [];
  } catch {
    return [];
  }
}
function saveChannels() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(channels));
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
    status.textContent = "Не проверяется";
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
    remove.className = "icon-button";
    remove.type = "button";
    remove.textContent = "×";
    remove.title = "Удалить канал";
    remove.setAttribute("aria-label", "Удалить " + channel.name);
    remove.addEventListener("click", () => {
      channels = channels.filter(item => item.id !== channel.id);
      saveChannels();
      render();
    });
    actions.append(link, remove);
    card.append(avatar, info, status, actions);
    grid.append(card);
  });
  document.getElementById("totalCount").textContent = channels.length;
  document.getElementById("onlineCount").textContent = "—";
  document.getElementById("resultsLabel").textContent = visible.length + (visible.length === 1 ? " канал" : visible.length < 5 ? " канала" : " каналов");
  emptyState.classList.toggle("hidden", visible.length > 0);
  document.getElementById("emptyTitle").textContent = channels.length && !visible.length ? "Ничего не найдено" : "Здесь пока пусто";
  document.getElementById("emptyDescription").textContent = channels.length && !visible.length ? "Попробуй изменить запрос или выбрать другую платформу." : "Добавь первого стримера — соберём все каналы в одной ленте.";
  document.getElementById("emptyAddButton").classList.toggle("hidden", channels.length > 0 && !visible.length);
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
form.addEventListener("submit", event => {
  event.preventDefault();
  const data = new FormData(form);
  const name = String(data.get("name") || "").trim();
  const url = safeUrl(String(data.get("url") || "").trim());
  const platform = String(data.get("platform") || "");
  if (!name || !url || !platforms.includes(platform)) return;
  const duplicate = channels.some(item => item.url.toLowerCase() === url.toLowerCase());
  if (duplicate) {
    document.getElementById("streamerUrl").setCustomValidity("Этот канал уже добавлен.");
    document.getElementById("streamerUrl").reportValidity();
    return;
  }
  document.getElementById("streamerUrl").setCustomValidity("");
  channels.push({ id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()), name, url, platform });
  saveChannels();
  form.reset();
  closeDialog();
  activePlatform = "all";
  document.querySelectorAll(".filter").forEach(item => item.classList.toggle("active", item.dataset.platform === "all"));
  render();
});
document.getElementById("streamerUrl").addEventListener("input", event => event.target.setCustomValidity(""));
document.getElementById("notificationsButton").addEventListener("click", async () => {
  const label = document.getElementById("notificationsLabel");
  if (!("Notification" in window)) {
    label.textContent = "Не поддерживаются";
    return;
  }
  if (Notification.permission === "granted") {
    label.textContent = "Уведомления включены";
    return;
  }
  if (Notification.permission === "denied") {
    label.textContent = "Разреши в настройках браузера";
    return;
  }
  const permission = await Notification.requestPermission();
  label.textContent = permission === "granted" ? "Уведомления включены" : "Уведомления выключены";
});
render();