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
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      expires_in: tokenData.expires_in,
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
