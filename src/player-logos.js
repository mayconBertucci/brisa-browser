(() => {
  "use strict";

  const api = "https://iptv-org.github.io/api/";
  const maxBytes = 12 * 1024 * 1024;
  let logosRequest;
  let channelsRequest;

  async function loadCatalog(file) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(api + file, {
        signal: controller.signal,
        credentials: "omit",
        referrerPolicy: "no-referrer"
      });
      if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
        controller.abort();
        return [];
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      let json = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          controller.abort();
          return [];
        }
        json += decoder.decode(value, { stream: true });
      }
      const entries = JSON.parse(json + decoder.decode());
      return Array.isArray(entries) ? entries : [];
    } catch {
      return [];
    } finally {
      clearTimeout(timeout);
    }
  }

  function normalize(value) {
    if (typeof value !== "string") return "";
    return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/gu, " ");
  }

  function channelName(value) {
    return normalize(value).replace(
      /(?:[\s|_-]+(?:sd|hd|fhd|uhd|4k|8k|\d{3,4}[ip])|[\s|_-]*\((?:sd|hd|fhd|uhd|4k|8k|\d{3,4}[ip])\)|[\s|_-]*\[(?:sd|hd|fhd|uhd|4k|8k|\d{3,4}[ip])\])+$/u,
      ""
    );
  }

  function indexLogos(entries) {
    const index = new Map();
    for (const entry of entries) {
      if (typeof entry?.channel !== "string") continue;
      const logos = index.get(entry.channel) ?? [];
      logos.push(entry);
      index.set(entry.channel, logos);
    }
    return index;
  }

  function indexChannels(entries) {
    const index = new Map();
    for (const entry of entries) {
      if (typeof entry?.id !== "string") continue;
      const aliases = Array.isArray(entry.alt_names) ? entry.alt_names : [];
      for (const name of [entry.name, ...aliases]) {
        const key = channelName(name);
        if (!key) continue;
        const matches = index.get(key) ?? new Map();
        matches.set(entry.id, entry.country);
        index.set(key, matches);
      }
    }
    return index;
  }

  function matchingChannel(matches, region) {
    if (!matches?.size) return;
    if (matches.size === 1) return matches.keys().next().value;
    const key = normalize(region);
    if (!key) return;
    const countryNames = typeof Intl.DisplayNames === "function"
      ? ["pt", "es", "en"].map(locale => new Intl.DisplayNames(locale, { type: "region", fallback: "none" }))
      : [];
    const candidates = [...matches].filter(([, country]) => {
      if (typeof country !== "string" || !/^[a-z]{2}$/iu.test(country)) return false;
      const code = country.toUpperCase() === "UK" ? "GB" : country.toUpperCase();
      return key === code.toLowerCase() || (key === "uk" && code === "GB") ||
        countryNames.some(names => normalize(names.of(code)) === key);
    });
    if (candidates.length === 1) return candidates[0][0];
  }

  function candidateUrls(logos, feed) {
    const generic = logos.filter(logo => logo.feed == null);
    const exact = feed ? logos.filter(logo => logo.feed === feed) : [];
    const singleFeed = !feed && !generic.length && logos.every(logo => logo.feed === logos[0]?.feed);
    const groups = singleFeed ? [logos] : [exact, generic];
    const urls = new Set();
    for (const group of groups) {
      for (const current of [true, false]) {
        for (const logo of group) {
          if ((logo.in_use === true) !== current || typeof logo.url !== "string") continue;
          try {
            const url = new URL(logo.url);
            if (url.protocol === "https:" && !url.username && !url.password) urls.add(url.href);
          } catch {
            continue;
          }
          if (urls.size === 4) return [...urls];
        }
      }
    }
    return [...urls];
  }

  globalThis.brisaChannelLogos = async function ({ id, title, region } = {}) {
    const [channel, feed] = typeof id === "string" ? id.trim().split(/@([^@]+)$/u) : [];
    const name = channelName(title);
    if (!channel && !name) return [];

    logosRequest ??= loadCatalog("logos.json").then(indexLogos);
    if (!channel && name) channelsRequest ??= loadCatalog("channels.json").then(indexChannels);
    const logos = await logosRequest;
    if (logos.has(channel)) return candidateUrls(logos.get(channel), feed);
    if (!name || !logos.size) return [];

    channelsRequest ??= loadCatalog("channels.json").then(indexChannels);
    const channels = await channelsRequest;
    const match = matchingChannel(channels.get(name), region);
    return match && logos.has(match) ? candidateUrls(logos.get(match)) : [];
  };
})();
