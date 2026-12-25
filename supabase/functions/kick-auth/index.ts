// Supabase Edge Function: kick-auth
// Deploy with JWT verification disabled. The function only exchanges an OAuth code;
// the Kick client secret never leaves this server-side function.
const corsHeaders = {
  "Access-Control-Allow-Origin": "https://widbifs.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const body = await req.json();
    const clientId = Deno.env.get("KICK_CLIENT_ID");
    const clientSecret = Deno.env.get("KICK_CLIENT_SECRET");
    const expectedRedirect = "https://widbifs.github.io/streamhub/";

    if (!clientId || !clientSecret) return json({ error: "Kick secrets are not configured in Supabase" }, 500);

    if (body.action === "check_youtube_statuses") {
      const urls = Array.isArray(body.urls) ? [...new Set(body.urls.filter((value: unknown) => typeof value === "string" && value.length <= 500))].slice(0, 50) : [];
      if (!urls.length) return json({ statuses: {} });

      const statuses: Record<string, string> = {};
      await Promise.all(urls.map(async (value: string) => {
        try {
          const channelUrl = new URL(value);
          const path = channelUrl.pathname.endsWith("/") ? channelUrl.pathname.slice(0, -1) : channelUrl.pathname;
          const parts = path.split("/").filter(Boolean);
          if (!["youtube.com", "www.youtube.com", "m.youtube.com"].includes(channelUrl.hostname.toLowerCase())
            || !(parts.length === 1 && parts[0].startsWith("@") || parts.length === 2 && ["channel", "c", "user"].includes(parts[0]))) {
            statuses[value] = "error";
            return;
          }

          const liveUrl = new URL(path + "/live", "https://www.youtube.com");
          const page = await fetch(liveUrl, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
              "Accept-Language": "en-US,en;q=0.9"
            },
            redirect: "follow"
          });
          if (!page.ok) throw new Error("YouTube HTTP " + page.status);
          const html = await page.text();
          if (!html || /consent\.youtube\.com|captcha|unusual traffic/i.test(page.url + " " + html.slice(0, 3000))) {
            throw new Error("YouTube returned a consent or verification page");
          }

          // YouTube may redirect /live to the active watch page. Check the final URL first.
          const finalUrl = new URL(page.url);
          if (finalUrl.pathname === "/watch" && finalUrl.searchParams.has("v")) {
            statuses[value] = "online";
            return;
          }

          // Otherwise inspect the actual player response, not the page canonical
          // (which can still point to the channel even during a live stream).
          function extractJsonAfter(marker: string) {
            const markerIndex = html.indexOf(marker);
            if (markerIndex < 0) return null;
            const start = html.indexOf("{", markerIndex + marker.length);
            if (start < 0) return null;
            let depth = 0;
            let inString = false;
            let escaped = false;
            for (let i = start; i < html.length; i++) {
              const char = html[i];
              if (inString) {
                if (escaped) escaped = false;
                else if (char === "\\\\") escaped = true;
                else if (char === '"') inString = false;
                continue;
              }
              if (char === '"') inString = true;
              else if (char === "{") depth++;
              else if (char === "}" && --depth === 0) {
                try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
              }
            }
            return null;
          }

          const player = extractJsonAfter("ytInitialPlayerResponse");
          const isLive = player?.videoDetails?.isLive === true
            || player?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow === true;
          if (isLive) {
            statuses[value] = "online";
            return;
          }

          const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)
            || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
          if (!canonical?.[1]) throw new Error("YouTube live status could not be determined");
          const canonicalUrl = new URL(canonical[1], "https://www.youtube.com");
          statuses[value] = canonicalUrl.pathname === "/watch" && canonicalUrl.searchParams.has("v")
            ? "online"
            : "offline";
        } catch (error) {
          statuses[value] = "error";
          console.error("YouTube channel check failed:", value, error);
        }
      }));
      return json({ statuses }, 200);
    }

    if (body.action === "check_statuses") {
      const slugs = Array.isArray(body.slugs) ? [...new Set(body.slugs.filter((slug: unknown) => typeof slug === "string" && /^[a-zA-Z0-9_-]{1,25}$/.test(slug)))].slice(0, 50) : [];
      if (!slugs.length) return json({ statuses: {} });

      const tokenResponse = await fetch("https://id.kick.com/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: clientSecret,
        }),
      });
      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok || !tokenData.access_token) {
        return json({ error: tokenData.error_description || tokenData.error || "Kick app token failed" }, 502);
      }

      const apiUrl = new URL("https://api.kick.com/public/v1/channels");
      slugs.forEach((slug: string) => apiUrl.searchParams.append("slug", slug));
      const channelsResponse = await fetch(apiUrl, {
        headers: { Authorization: "Bearer " + tokenData.access_token },
      });
      const channelsData = await channelsResponse.json();
      if (!channelsResponse.ok || !Array.isArray(channelsData.data)) {
        return json({ error: channelsData.message || "Kick channels API failed" }, 502);
      }

      const statuses: Record<string, string> = {};
      for (const channel of channelsData.data) {
        if (channel.slug) statuses[String(channel.slug).toLowerCase()] = channel.stream?.is_live ? "online" : "offline";
      }
      for (const slug of slugs) if (!(slug in statuses)) statuses[slug] = "offline";
      return json({ statuses }, 200);
    }

    const { code, code_verifier, redirect_uri } = body;
    if (!code || !code_verifier || redirect_uri !== expectedRedirect) {
      return json({ error: "Invalid OAuth request" }, 400);
    }

    const tokenResponse = await fetch("https://id.kick.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: expectedRedirect,
        code_verifier,
        code,
      }),
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) {
      return json({ error: tokenData.error_description || tokenData.error || "Kick token exchange failed" }, 401);
    }

    const userResponse = await fetch("https://api.kick.com/public/v1/users", {
      headers: { Authorization: "Bearer " + tokenData.access_token },
    });
    const userData = await userResponse.json();
    if (!userResponse.ok || !Array.isArray(userData.data) || !userData.data[0]) {
      return json({ error: "Не удалось получить профиль Kick" }, 502);
    }

    const user = userData.data[0];
    return json({
      user: {
        user_id: user.user_id,
        name: user.name,
        profile_picture: user.profile_picture,
        email: user.email ?? null,
      },
    }, 200);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unexpected error" }, 500);
  }
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
