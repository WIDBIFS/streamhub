// StreamHub Kick API, OAuth and private channel storage.
const corsHeaders = {
  "Access-Control-Allow-Origin": "https://widbifs.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const expectedRedirect = "https://widbifs.github.io/streamhub/";

function validChannelUrl(platform: unknown, value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    const allowed = platform === "Twitch"
      ? host === "twitch.tv" || host === "www.twitch.tv"
      : platform === "Kick"
        ? host === "kick.com" || host === "www.kick.com"
        : false;
    const parts = url.pathname.split("/").filter(Boolean);
    return allowed && parts.length === 1 && /^[a-zA-Z0-9_.-]{1,60}$/.test(parts[0]);
  } catch { return false; }
}
const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
async function kickToken(body: Record<string, string>) {
  const clientId = Deno.env.get("KICK_CLIENT_ID");
  const clientSecret = Deno.env.get("KICK_CLIENT_SECRET");
  if (!clientId || !clientSecret) throw new Error("Kick secrets are not configured in Supabase");
  const response = await fetch("https://id.kick.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: clientId, client_secret: clientSecret }),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error(data.error_description || data.error || "Kick token request failed");
  return data;
}
async function kickUser(accessToken: string) {
  const response = await fetch("https://api.kick.com/public/v1/users", {
    headers: { Authorization: "Bearer " + accessToken },
  });
  const data = await response.json();
  if (!response.ok || !Array.isArray(data.data) || !data.data[0]) throw new Error("Не удалось получить профиль Kick");
  const u = data.data[0];
  return { user_id: String(u.user_id), name: u.name, profile_picture: u.profile_picture, email: u.email ?? null };
}
async function appToken() {
  return (await kickToken({ grant_type: "client_credentials" })).access_token as string;
}
async function twitchAppToken() {
  const clientId = Deno.env.get("TWITCH_CLIENT_ID");
  const clientSecret = Deno.env.get("TWITCH_CLIENT_SECRET");
  if (!clientId || !clientSecret) throw new Error("Twitch API credentials are not configured in Supabase");
  const response = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" }),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error(data.message || data.error || "Twitch app token request failed");
  return { accessToken: data.access_token as string, clientId };
}
async function twitchUser(login: string, token: { accessToken: string; clientId: string }) {
  const url = new URL("https://api.twitch.tv/helix/users");
  url.searchParams.set("login", login);
  const response = await fetch(url, { headers: { "Client-Id": token.clientId, Authorization: "Bearer " + token.accessToken } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "Twitch Get Users request failed");
  const user = Array.isArray(data.data) ? data.data[0] : null;
  return typeof user?.display_name === "string" && user.display_name.trim() ? user.display_name.trim() : null;
}
async function db(path: string, init: RequestInit = {}) {
  const response = await fetch(supabaseUrl + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: "Bearer " + serviceKey,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) throw new Error(data?.message || data?.details || "Database request failed (" + response.status + ")");
  return data;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json();
    const action = body.action;


    if (action === "stream_details") {
      const requested = Array.isArray(body.channels) ? body.channels.slice(0, 50) : [];
      const valid = requested.filter((c: any) => validChannelUrl(c?.platform, c?.url));
      const details: Record<string, any> = {};
      const kick = valid.filter((c: any) => c.platform === "Kick");
      if (kick.length) {
        try {
          const token = await appToken();
          for (let i = 0; i < kick.length; i += 50) {
            const batch = kick.slice(i, i + 50);
            const url = new URL("https://api.kick.com/public/v1/channels");
            batch.forEach((c: any) => url.searchParams.append("slug", new URL(c.url).pathname.split("/").filter(Boolean)[0]));
            const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
            const data = await response.json();
            if (!response.ok || !Array.isArray(data.data)) throw new Error(data.message || "Kick channels API failed");
            const channelBySlug = new Map<string, any>();
            for (const channel of data.data) {
              const slug = String(channel.slug || "").toLowerCase();
              channelBySlug.set(slug, channel);
              details["Kick:" + slug] = {
                isLive: channel.stream?.is_live === true,
                viewers: channel.stream?.is_live === true && Number.isFinite(channel.stream?.viewer_count) ? channel.stream.viewer_count : null,
                category: channel.stream?.is_live === true ? (channel.category?.name || null) : null,
                title: channel.stream?.is_live === true ? (channel.stream_title || channel.stream?.title || null) : null
              };
            }
            // Resolve the public display name (including its original capitalization) via Kick Users API.
            const userIds = [...new Set(data.data.map((channel: any) => channel.broadcaster_user_id).filter((id: any) => id != null).map((id: any) => String(id)))];
            if (userIds.length) {
              const usersUrl = new URL("https://api.kick.com/public/v1/users");
              userIds.forEach((id: string) => usersUrl.searchParams.append("id", id));
              const usersResponse = await fetch(usersUrl, { headers: { Authorization: "Bearer " + token } });
              const usersData = await usersResponse.json();
              if (usersResponse.ok && Array.isArray(usersData.data)) {
                const displayNames = new Map<string, string>();
                for (const user of usersData.data) {
                  if (user.user_id != null && typeof user.name === "string" && user.name.trim()) {
                    displayNames.set(String(user.user_id), user.name.trim());
                  }
                }
                for (const [slug, channel] of channelBySlug) {
                  const displayName = displayNames.get(String(channel.broadcaster_user_id));
                  if (displayName) details["Kick:" + slug].displayName = displayName;
                }
              }
            }
          }
        } catch (error) {
          console.error("Kick stream details failed:", error);
        }
      }
      const twitch = valid.filter((c: any) => c.platform === "Twitch");
      let twitchToken: { accessToken: string; clientId: string } | null = null;
      if (twitch.length) {
        try {
          twitchToken = await twitchAppToken();
        } catch (error) {
          // Existing Twitch stream metadata remains available without these credentials.
          console.error("Twitch display-name API unavailable:", error);
        }
      }
      await Promise.all(twitch.map(async (channel: any) => {
        const slug = new URL(channel.url).pathname.split("/").filter(Boolean)[0].toLowerCase();
        try {
          const endpoints = ["viewercount", "game", "title"];
          const values = await Promise.all(endpoints.map(async endpoint => {
            const response = await fetch("https://decapi.me/twitch/" + endpoint + "/" + encodeURIComponent(slug), { headers: { "Cache-Control": "no-cache" } });
            if (!response.ok) throw new Error("Twitch metadata request failed");
            return (await response.text()).trim();
          }));
          const offline = /\\bis offline\\b|STREAMHUB_OFFLINE|offline/i.test(values[0]);
          const viewers = offline ? null : Number(values[0].replace(/[^0-9]/g, ""));
          const clean = (value: string) => !value || /^(error|not found|unknown|none|null)$/i.test(value) ? null : value;
          const detail: Record<string, any> = {
            isLive: !offline && Number.isFinite(viewers),
            viewers: !offline && Number.isFinite(viewers) ? viewers : null,
            category: offline ? null : clean(values[1]),
            title: offline ? null : clean(values[2])
          };
          if (twitchToken) {
            try {
              const displayName = await twitchUser(slug, twitchToken);
              if (displayName) detail.displayName = displayName;
            } catch (error) {
              console.error("Twitch display-name lookup failed:", slug, error);
            }
          }
          details["Twitch:" + slug] = detail;
        } catch (error) {
          console.error("Twitch stream details failed:", slug, error);
        }
      }));
      return json({ details });
    }

    if (action === "check_statuses") {
      const slugs = Array.isArray(body.slugs)
        ? [...new Set(body.slugs.filter((s: unknown) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,25}$/.test(s)))].slice(0, 50)
        : [];
      if (!slugs.length) return json({ statuses: {} });
      const token = await appToken();
      const url = new URL("https://api.kick.com/public/v1/channels");
      slugs.forEach((slug: string) => url.searchParams.append("slug", slug));
      const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.data)) return json({ error: data.message || "Kick channels API failed" }, 502);
      const statuses: Record<string, string> = {};
      for (const channel of data.data) if (channel.slug) statuses[String(channel.slug).toLowerCase()] = channel.stream?.is_live ? "online" : "offline";
      for (const slug of slugs) if (!(slug in statuses)) statuses[slug] = "offline";
      return json({ statuses });
    }

    if (action === "channel_avatars") {
      const channels = Array.isArray(body.channels)
        ? body.channels.filter((c: any) => c?.platform === "Kick" && validChannelUrl("Kick", c.url)).slice(0, 50)
        : [];
      const slugs = channels.map((c: any) => {
        try { return { url: c.url, slug: new URL(c.url).pathname.split("/").filter(Boolean)[0] }; } catch { return null; }
      }).filter((x: any) => x && /^[a-zA-Z0-9_-]{1,60}$/.test(x.slug));
      const avatars: Record<string, string> = {};
      if (slugs.length) {
        const token = await appToken();
        const apiUrl = new URL("https://api.kick.com/public/v1/channels");
        slugs.forEach((x: any) => apiUrl.searchParams.append("slug", x.slug));
        const response = await fetch(apiUrl, { headers: { Authorization: "Bearer " + token } });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.data)) return json({ error: data.message || "Kick channels API failed" }, 502);

        // The channels endpoint contains banner/stream images, not reliable profile avatars.
        // Resolve actual profile pictures through Kick's public users endpoint.
        const channelByUserId = new Map<string, string>();
        for (const channel of data.data) {
          const match = slugs.find((x: any) => x.slug.toLowerCase() === String(channel.slug || "").toLowerCase());
          if (match && channel.broadcaster_user_id != null) {
            channelByUserId.set(String(channel.broadcaster_user_id), match.url);
          }
        }
        const usersUrl = new URL("https://api.kick.com/public/v1/users");
        for (const userId of channelByUserId.keys()) usersUrl.searchParams.append("id", userId);
        if (channelByUserId.size) {
          const usersResponse = await fetch(usersUrl, { headers: { Authorization: "Bearer " + token } });
          const usersData = await usersResponse.json();
          if (usersResponse.ok && Array.isArray(usersData.data)) {
            for (const user of usersData.data) {
              const url = channelByUserId.get(String(user.user_id));
              const picture = user.profile_picture;
              if (url && typeof picture === "string" && picture.startsWith("https://") &&
                  !picture.includes("default-profile-pictures/")) {
                avatars[url] = picture;
              }
            }
          }
        }
      }
      return json({ avatars });
    }

    if (action === "public_stats") {
      const rows = await db("channels?select=platform,url,owner_kick_id");
      const pushRows = await db("streamhub_push_subscriptions?select=owner_kick_id");
      const userIds = new Set<string>();
      for (const row of [...(Array.isArray(rows) ? rows : []), ...(Array.isArray(pushRows) ? pushRows : [])]) {
        if (typeof row?.owner_kick_id === "string" && row.owner_kick_id) userIds.add(row.owner_kick_id);
      }
      const unique = new Map<string, { platform: string; slug: string }>();
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!validChannelUrl(row?.platform, row?.url)) continue;
        try {
          const parsed = new URL(row.url);
          const platform = row.platform.toLowerCase();
          const slug = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
          if (!slug) continue;
          const key = platform + ":" + parsed.origin.toLowerCase() + "/" + slug;
          if (!unique.has(key)) unique.set(key, { platform, slug });
        } catch {}
      }
      const channels = [...unique.values()];
      let online = 0;
      let viewers = 0;
      const kick = channels.filter((c) => c.platform === "kick");
      if (kick.length) {
        try {
          const token = await appToken();
          for (let i = 0; i < kick.length; i += 50) {
            const batch = kick.slice(i, i + 50);
            const url = new URL("https://api.kick.com/public/v1/channels");
            batch.forEach((c) => url.searchParams.append("slug", c.slug));
            const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
            const data = await response.json();
            if (response.ok && Array.isArray(data.data)) {
              const liveChannels = data.data.filter((c: any) => c?.stream?.is_live === true);
              online += liveChannels.length;
              viewers += liveChannels.reduce((sum: number, c: any) => sum + (Number.isFinite(c?.stream?.viewer_count) ? Math.max(0, c.stream.viewer_count) : 0), 0);
            }
          }
        } catch (error) {
          console.error("Public Kick stats failed:", error);
        }
      }
      const twitch = channels.filter((c) => c.platform === "twitch");
      const twitchResults = await Promise.all(twitch.map(async (channel) => {
        try {
          const [uptimeResponse, viewersResponse] = await Promise.all([
            fetch("https://decapi.me/twitch/uptime/" + encodeURIComponent(channel.slug) + "?offline_msg=STREAMHUB_OFFLINE"),
            fetch("https://decapi.me/twitch/viewercount/" + encodeURIComponent(channel.slug))
          ]);
          if (!uptimeResponse.ok || !viewersResponse.ok) return { online: false, viewers: 0 };
          const uptime = (await uptimeResponse.text()).trim();
          const rawViewers = (await viewersResponse.text()).trim();
          const isLive = !!uptime && !/STREAMHUB_OFFLINE| is offline|offline|error|bad request|not found/i.test(uptime);
          const count = Number(rawViewers.replace(/[^0-9]/g, ""));
          return { online: isLive, viewers: isLive && Number.isFinite(count) ? Math.max(0, count) : 0 };
        } catch {
          return { online: false, viewers: 0 };
        }
      }));
      online += twitchResults.filter((item) => item.online).length;
      viewers += twitchResults.reduce((sum, item) => sum + item.viewers, 0);
      return json({ users: userIds.size, streamers: channels.length, online, viewers });
    }

    if (action === "refresh_kick_token") {
      if (!body.refresh_token) return json({ error: "Missing refresh token" }, 400);
      const token = await kickToken({ grant_type: "refresh_token", refresh_token: body.refresh_token });
      const user = await kickUser(token.access_token);
      return json({ user, access_token: token.access_token, refresh_token: token.refresh_token, expires_in: token.expires_in });
    }

    if (action === "oauth_exchange" || (!action && body.code)) {
      if (!body.code || !body.code_verifier || body.redirect_uri !== expectedRedirect) return json({ error: "Invalid OAuth request" }, 400);
      const token = await kickToken({
        grant_type: "authorization_code",
        redirect_uri: expectedRedirect,
        code_verifier: body.code_verifier,
        code: body.code,
      });
      const user = await kickUser(token.access_token);
      return json({ user, access_token: token.access_token, refresh_token: token.refresh_token, expires_in: token.expires_in });
    }

    const auth = req.headers.get("Authorization") || "";
    const accessToken = auth.replace(/^Bearer\s+/i, "");
    if (!accessToken || accessToken === serviceKey) return json({ error: "Unauthorized" }, 401);
    let user;
    try { user = await kickUser(accessToken); } catch { return json({ error: "Сессия Kick истекла. Войди снова." }, 401); }
    const ownerId = user.user_id;

    if (action === "channels_list") {
      const channels = await db("channels?select=id,name,url,platform,created_at&owner_kick_id=eq." + encodeURIComponent(ownerId) + "&order=created_at.desc");
      return json({ channels });
    }
    if (action === "channels_add") {
      const { name, url, platform } = body;
      if (typeof name !== "string" || !/^[a-zA-Z0-9_.-]{1,60}$/.test(name) ||
          typeof url !== "string" || !validChannelUrl(platform, url) ||
          new URL(url).pathname.split("/").filter(Boolean)[0]?.toLowerCase() !== name.toLowerCase()) {
        return json({ error: "Некорректная ссылка или имя канала" }, 400);
      }
      const rows = await db("channels", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ owner_kick_id: ownerId, name, url, platform }),
      });
      return json({ channel: Array.isArray(rows) ? rows[0] : rows });
    }
    if (action === "channels_delete") {
      if (typeof body.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) return json({ error: "Некорректный ID канала" }, 400);
      await db("channels?id=eq." + encodeURIComponent(body.id) + "&owner_kick_id=eq." + encodeURIComponent(ownerId), {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      });
      return json({ success: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unexpected error" }, 500);
  }
});
