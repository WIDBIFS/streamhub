import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "https://widbifs.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

const VAPID_PUBLIC = "BPtfbscRlYapKXWStNIl7L6XerypeKOmqBXbE5juPz5XjYDc4lKTindOFnsdZUyZu28B2u_22x1diGPN6NF8_LU";
const supa = Deno.env.get("SUPABASE_URL")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const kickId = Deno.env.get("KICK_CLIENT_ID")!;
const kickSecret = Deno.env.get("KICK_CLIENT_SECRET")!;
const privateKey = Deno.env.get("VAPID_PRIVATE_KEY")!;
const cronSecret = Deno.env.get("STREAMHUB_CRON_SECRET")!;

const headers = { apikey: service, Authorization: "Bearer " + service, "Content-Type": "application/json" };
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(supa + "/rest/v1/" + path, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error("DB " + r.status + ": " + t);
  return t ? JSON.parse(t) : null;
}
async function ownerFromKick(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  const r = await fetch("https://api.kick.com/public/v1/users", { headers: { Authorization: "Bearer " + token } });
  const j = await r.json();
  return r.ok && j?.data?.[0]?.user_id ? String(j.data[0].user_id) : null;
}
function configurePush() {
  if (!privateKey) throw new Error("VAPID_PRIVATE_KEY is missing");
  webpush.setVapidDetails("mailto:admin@streamhub.app", VAPID_PUBLIC, privateKey);
}
function validatePushEndpoint(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048) {
    throw new Error("Invalid push endpoint");
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Invalid push endpoint"); }
  if (url.protocol !== "https:" || url.username || url.password ||
      (url.port !== "" && url.port !== "443")) {
    throw new Error("Push endpoint must use HTTPS on the standard port");
  }
  const host = url.hostname.toLowerCase();
  const allowed =
    host === "fcm.googleapis.com" ||
    host === "updates.push.services.mozilla.com" ||
    host === "push.services.mozilla.com" ||
    host === "web.push.apple.com" ||
    host.endsWith(".notify.windows.com");
  if (!allowed) throw new Error("Unsupported push service host");
  return url.toString();
}

async function sendCategoryPush(row: any, channel: any, previousCategory: string, nextCategory: string) {
  const payload = JSON.stringify({
    title: channel.name + " сменил категорию",
    body: previousCategory + " → " + nextCategory,
    url: channel.url,
    tag: "streamhub-category-" + channel.id,
  });
  const endpoint = validatePushEndpoint(row.subscription?.endpoint);
  await webpush.sendNotification({ ...row.subscription, endpoint }, payload, { TTL: 3600 });
}
async function sendLivePush(row: any, channel: any) {
  const payload = JSON.stringify({
    title: channel.name + " начал трансляцию",
    body: "Сейчас в эфире на " + channel.platform,
    url: channel.url,
    tag: "streamhub-live-" + channel.id,
  });
  const endpoint = validatePushEndpoint(row.subscription?.endpoint);
  await webpush.sendNotification({ ...row.subscription, endpoint }, payload, { TTL: 3600 });
}
async function getKickToken() {
  const r = await fetch("https://id.kick.com/oauth/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: kickId, client_secret: kickSecret }),
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error("Kick app token failed");
  return j.access_token;
}
async function statusOf(channel: any, kickToken: string): Promise<string> {
  try {
    const u = new URL(channel.url);
    const slug = u.pathname.split("/").filter(Boolean).filter((x: string) => !["channel","channels"].includes(x.toLowerCase()))[0];
    if (!slug) return "error";
    if (channel.platform === "Twitch") {
      const r = await fetch("https://decapi.me/twitch/uptime/" + encodeURIComponent(slug) + "?offline_msg=STREAMHUB_OFFLINE");
      if (!r.ok) return "error";
      const t = (await r.text()).trim();
      if (!t || /error|bad request|not found/i.test(t)) return "error";
      return /STREAMHUB_OFFLINE| is offline|offline/i.test(t) ? "offline" : "online";
    }
    if (channel.platform === "Kick") {
      const r = await fetch("https://api.kick.com/public/v1/channels?slug=" + encodeURIComponent(slug), { headers: { Authorization: "Bearer " + kickToken } });
      const j = await r.json();
      if (!r.ok || !Array.isArray(j.data)) return "error";
      const found = j.data.find((x: any) => String(x.slug).toLowerCase() === slug.toLowerCase());
      return found ? (found.stream?.is_live ? "online" : "offline") : "offline";
    }
    if (channel.platform === "W.TV") {
      const r = await fetch("https://streams-search-service.w.tv/api/v1/search?text=" + encodeURIComponent(slug), {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json", Referer: "https://w.tv/", Origin: "https://w.tv" },
      });
      if (!r.ok) return "error";
      const j = await r.json();
      const arr = [...(Array.isArray(j.channels) ? j.channels : []), ...(Array.isArray(j.data) ? j.data : [])];
      const found = arr.find((x: any) => String((x.channel || x).name || "").toLowerCase() === slug.toLowerCase());
      const c = found?.channel || found;
      if (!c) return "error";
      if (typeof c.live === "boolean") return c.live ? "online" : "offline";
      if (!c.channelId && !c.id) return "error";
      const d = await fetch("https://streams-search-service.w.tv/api/v1/channels/" + encodeURIComponent(c.channelId || c.id) + "?user_lang=ru", {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json", Referer: "https://w.tv/", Origin: "https://w.tv" },
      });
      if (!d.ok) return "error";
      const dj = await d.json();
      return typeof dj.channel?.live === "boolean" ? (dj.channel.live ? "online" : "offline") : "error";
    }
    if (channel.platform === "YouTube") {
      const path = u.pathname.endsWith("/") ? u.pathname.slice(0, -1) : u.pathname;
      const r = await fetch(new URL(path + "/live", "https://www.youtube.com"), {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36", "Accept-Language": "en-US,en;q=0.9" },
        redirect: "follow",
      });
      if (!r.ok) return "error";
      const html = await r.text();
      if (/consent\.youtube\.com|captcha|unusual traffic/i.test(r.url + " " + html.slice(0, 3000))) return "error";
      const final = new URL(r.url);
      if (final.pathname === "/watch" && final.searchParams.has("v")) return "online";
      const m = html.match(/"isLiveNow"\s*:\s*(true|false)|"isLive"\s*:\s*(true|false)/);
      if (m) return (m[1] === "true" || m[2] === "true") ? "online" : "offline";
      return "error";
    }
    return "error";
  } catch (e) {
    console.error("status check", channel.url, e);
    return "error";
  }
}

async function categoryOf(channel: any, kickToken: string): Promise<string | null> {
  try {
    const url = new URL(channel.url);
    const slug = url.pathname.split("/").filter(Boolean).filter((x: string) => !["channel", "channels"].includes(x.toLowerCase()))[0];
    if (!slug) return null;
    if (channel.platform === "Kick") {
      const response = await fetch("https://api.kick.com/public/v1/channels?slug=" + encodeURIComponent(slug), {
        headers: { Authorization: "Bearer " + kickToken },
      });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.data)) return null;
      const found = data.data.find((item: any) => String(item.slug).toLowerCase() === slug.toLowerCase());
      if (!found?.stream?.is_live) return null;
      const category = found.category?.name;
      return typeof category === "string" && category.trim() ? category.trim() : null;
    }
    if (channel.platform === "Twitch") {
      const response = await fetch("https://decapi.me/twitch/game/" + encodeURIComponent(slug), {
        headers: { "Cache-Control": "no-cache" },
      });
      if (!response.ok) return null;
      const category = (await response.text()).trim();
      if (!category || /^(error|not found|unknown|none|null|offline)$/i.test(category)) return null;
      return category;
    }
    return null;
  } catch (error) {
    console.error("Category check failed:", channel.url, error);
    return null;
  }
}

async function poll() {
  if (!supa || !service || !kickId || !kickSecret || !privateKey) throw new Error("Required server secrets are missing");
  configurePush();
  const channels = await db("channels?select=id,name,url,platform,owner_kick_id,notify_live,notify_category&owner_kick_id=not.is.null");
  const subscriptions = await db("streamhub_push_subscriptions?select=owner_kick_id,endpoint,subscription");
  const kickToken = await getKickToken();
  let checked = 0, notified = 0, errors = 0;
  for (const channel of channels) {
    const current = await statusOf(channel, kickToken);
    if (current === "error") { errors++; continue; }
    const previousRows = await db("streamhub_channel_states?select=status,category&channel_id=eq." + encodeURIComponent(channel.id));
    const previous = previousRows?.[0]?.status;
    const previousCategory = typeof previousRows?.[0]?.category === "string" ? previousRows[0].category : null;
    const notifyLive = channel.notify_live !== false;
    const notifyCategory = channel.notify_category === true;
    const liveStarted = previous === "offline" && current === "online";
    const currentCategory = current === "online" ? await categoryOf(channel, kickToken) : null;
    const categoryChanged = previous === "online" && current === "online" &&
      !!previousCategory && !!currentCategory &&
      previousCategory.trim().toLocaleLowerCase() !== currentCategory.trim().toLocaleLowerCase();
    await db("streamhub_channel_states", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        channel_id: channel.id,
        owner_kick_id: channel.owner_kick_id,
        status: current,
        category: current === "online" ? (currentCategory || previousCategory) : null,
        updated_at: new Date().toISOString()
      }),
    });
    checked++;
    if ((liveStarted && notifyLive) || (categoryChanged && notifyCategory)) {
      const owners = subscriptions.filter((s: any) => String(s.owner_kick_id) === String(channel.owner_kick_id));
      for (const row of owners) {
        try {
          if (liveStarted && notifyLive) await sendLivePush(row, channel);
          if (categoryChanged && notifyCategory) await sendCategoryPush(row, channel, previousCategory!, currentCategory!);
          notified++;
        } catch (e) {
          const status = (e as any)?.statusCode;
          if (status === 404 || status === 410) {
            await db("streamhub_push_subscriptions?endpoint=eq." + encodeURIComponent(row.endpoint), { method: "DELETE" });
          } else console.error("Push delivery failed", status, e);
        }
      }
    }
  }
  return { checked, notified, errors };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === "health") {
      let vapid = false;
      try { configurePush(); vapid = true; } catch {}
      return json({ functionActive: true, vapidPrivateKeyConfigured: Boolean(privateKey), cronSecretConfigured: Boolean(cronSecret), kickCredentialsConfigured: Boolean(kickId && kickSecret), webPushReady: vapid });
    }
    if (body.action === "poll") {
      if (!cronSecret || req.headers.get("x-cron-secret") !== cronSecret) return json({ error: "Unauthorized" }, 401);
      return json(await poll());
    }
    const owner = await ownerFromKick(req);
    if (!owner) return json({ error: "Kick authorization required" }, 401);
    if (body.action === "preferences_get") {
      const rows = await db("channels?select=id,notify_live,notify_category&owner_kick_id=eq." + encodeURIComponent(owner));
      return json({ preferences: (rows || []).map((row: any) => ({
        channel_id: row.id,
        notify_live: row.notify_live !== false,
        notify_category: row.notify_category === true
      })) });
    }
    if (body.action === "preferences_update") {
      const channelId = typeof body.channel_id === "string" ? body.channel_id : "";
      const preference = body.preference;
      const enabled = body.enabled;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(channelId) ||
          !["notify_live", "notify_category"].includes(preference) || typeof enabled !== "boolean") {
        return json({ error: "Invalid notification preference" }, 400);
      }
      const owned = await db("channels?select=id&id=eq." + encodeURIComponent(channelId) + "&owner_kick_id=eq." + encodeURIComponent(owner));
      if (!owned?.length) return json({ error: "Channel not found" }, 404);
      await db("channels?id=eq." + encodeURIComponent(channelId) + "&owner_kick_id=eq." + encodeURIComponent(owner), {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ [preference]: enabled })
      });
      return json({ success: true, channel_id: channelId, preference, enabled });
    }
    if (body.action === "test") {
      configurePush();
      const rows = await db("streamhub_push_subscriptions?select=endpoint,subscription&owner_kick_id=eq." + encodeURIComponent(owner));
      if (!rows.length) return json({ error: "Push-подписка не найдена" }, 404);
      const payload = JSON.stringify({
        title: "StreamHub — тестовое уведомление",
        body: "Push работает! Уведомления о начале стримов готовы.",
        url: "https://widbifs.github.io/streamhub/",
        tag: "streamhub-test-" + Date.now()
      });
      const results = await Promise.all(rows.map(async row => {
        try {
          const endpoint = validatePushEndpoint(row.subscription?.endpoint);
          await webpush.sendNotification({ ...row.subscription, endpoint }, payload, { TTL: 60 });
          return { success: true };
        } catch (e) {
          const status = (e as any)?.statusCode;
          if (status === 404 || status === 410) {
            await db("streamhub_push_subscriptions?endpoint=eq." + encodeURIComponent(row.endpoint), { method: "DELETE" });
          }
          return { success: false, status: status || null };
        }
      }));
      const sent = results.filter(x => x.success).length;
      return sent ? json({ success: true, sent }) : json({ error: "Push-провайдер не принял уведомление", results }, 502);
    }
    if (body.action === "subscribe") {
      const sub = body.subscription;
      if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth ||
          typeof sub.keys.p256dh !== "string" || typeof sub.keys.auth !== "string" ||
          sub.keys.p256dh.length > 256 || sub.keys.auth.length > 256) {
        return json({ error: "Invalid subscription" }, 400);
      }
      let endpoint: string;
      try { endpoint = validatePushEndpoint(sub.endpoint); }
      catch { return json({ error: "Unsupported push endpoint" }, 400); }
      await db("streamhub_push_subscriptions?on_conflict=endpoint", {
        method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ owner_kick_id: owner, endpoint, subscription: { ...sub, endpoint } }),
      });
      return json({ success: true });
    }
    if (body.action === "unsubscribe") {
      const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
      if (endpoint) await db("streamhub_push_subscriptions?endpoint=eq." + encodeURIComponent(endpoint) + "&owner_kick_id=eq." + encodeURIComponent(owner), { method: "DELETE" });
      return json({ success: true });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : "Unexpected error" }, 500);
  }
});
