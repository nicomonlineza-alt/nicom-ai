import { readBody, send, clip } from "./_lib/llm.js";

const SOCIAL_SITES = ["facebook.com", "instagram.com", "linkedin.com", "x.com", "twitter.com", "tiktok.com", "youtube.com", "reddit.com"];

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
  const body = await readBody(req);
  const type = ["social", "mentions"].includes(body.type) ? body.type : "";
  const query = clip(body.query, 180).trim();
  if (!type || !query) return send(res, 400, { error: "Enter a search term and choose a search panel." });

  const apiKey = process.env.GOOGLE_CSE_API_KEY;
  const cx = process.env.GOOGLE_CSE_CX;
  if (!apiKey || !cx) return send(res, 503, {
    error: "Web search is not connected yet. Add GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX in Vercel → Project Settings → Environment Variables, then redeploy.",
    setup: { searchConfigured: false }
  });

  try {
    const params = new URLSearchParams({ key: apiKey, cx, q: query, num: "10" });
    if (type === "social") params.set("q", "(" + query + ") (" + SOCIAL_SITES.map(site => "site:" + site).join(" OR ") + ")");
    const response = await fetch("https://www.googleapis.com/customsearch/v1?" + params.toString());
    const data = await response.json();
    if (!response.ok) {
      console.error("Custom Search failed", response.status, data?.error?.message || "");
      return send(res, 502, { error: "The search provider could not complete this request. Check the Custom Search configuration and try again." });
    }
    const results = (data.items || []).map(item => {
      let source = "";
      try { source = new URL(item.link).hostname.replace(/^www\./, ""); } catch {}
      return { title: clip(item.title, 240), link: item.link, snippet: clip(item.snippet, 700), source,
        date: item.pagemap?.metatags?.[0]?.["article:published_time"] || item.pagemap?.metatags?.[0]?.["og:updated_time"] || "" };
    });
    const channelsFound = new Set(results.map(item => SOCIAL_SITES.find(site => item.source === site || item.source.endsWith("." + site))).filter(Boolean)).size;
    return send(res, 200, { ok: true, type, query, totalResults: Number(data.searchInformation?.totalResults || results.length),
      channelsFound: type === "social" ? channelsFound : undefined, results });
  } catch (error) {
    console.error("Dashboard search error", error);
    return send(res, 500, { error: "The search could not be completed. Please try again." });
  }
}
