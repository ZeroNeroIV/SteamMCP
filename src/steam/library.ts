import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "../config.js";
import type { SteamHttp } from "./http.js";

const WEB = "https://api.steampowered.com";
const BATCH_SIZE = 100;
const DECK_LABEL: Record<number, string> = { 0: "unknown", 1: "unsupported", 2: "playable", 3: "verified" };

export interface Ctx {
  http: SteamHttp;
  cfg: Pick<Config, "defaultSteamId">;
  allowLocalFs?: boolean;
}

const isId = (s: string) => /^\d{17}$/.test(s);

export async function resolveSteamId(ctx: Ctx, input?: string): Promise<string> {
  const v = input ?? ctx.cfg.defaultSteamId;
  if (!v) throw new Error("No steamId given and no default Steam ID configured");
  if (isId(v)) return v;
  const vanity = v.replace(/^https?:\/\/steamcommunity\.com\/id\//, "").replace(/\/$/, "");
  const r: any = await ctx.http.getJson(`${WEB}/ISteamUser/ResolveVanityURL/v1/`, { vanityurl: vanity }, { key: true });
  if (r?.response?.success !== 1) throw new Error(`Could not resolve vanity URL "${v}"`);
  return r.response.steamid as string;
}

export async function getCategories(ctx: Ctx, language = "english") {
  const r: any = await ctx.http.getJson(
    `${WEB}/IStoreBrowseService/GetStoreCategories/v1/`,
    { language },
    { ttlMs: ctx.http.metadataTtlMs },
  );
  return ((r?.response?.categories ?? []) as any[]).map((c) => ({
    id: c.categoryid as number,
    name: (c.display_name || c.internal_name) as string,
    internalName: c.internal_name as string,
    type: c.type as number,
  }));
}

export async function getTags(ctx: Ctx, language = "english") {
  const r: any = await ctx.http.getJson(
    `${WEB}/IStoreService/GetTagList/v1/`,
    { language },
    { ttlMs: ctx.http.metadataTtlMs },
  );
  return ((r?.response?.tags ?? []) as any[]).map((t) => ({
    id: t.tagid as number,
    name: t.name as string,
  }));
}

export interface StoreItemSummary {
  appId: number;
  name: string;
  isFree: boolean;
  categoryIds: number[];
  tagIds: number[];
  platforms: { windows: boolean; mac: boolean; linux: boolean };
  steamDeck: string;
  steamDeckCode: number;
  reviewPercent?: number;
  reviewCount?: number;
  reviewScore?: string;
  releaseDate?: number;
  price?: {
    formatted: string;
    finalCents: number;
    originalCents?: number;
    discountPercent: number;
  };
}

function summarizeItem(it: any): StoreItemSummary {
  const cats = [
    ...(it.categories?.supported_player_categoryids ?? []),
    ...(it.categories?.feature_categoryids ?? []),
    ...(it.categories?.controller_categoryids ?? []),
  ] as number[];
  const deck = Number(it.platforms?.steam_deck_compat_category ?? 0);
  const rev = it.reviews?.summary_filtered;
  const po = it.best_purchase_option ?? it.purchase_options?.[0];
  return {
    appId: Number(it.appid ?? it.id),
    name: String(it.name ?? ""),
    isFree: Boolean(it.is_free),
    categoryIds: cats,
    tagIds: (it.tagids ?? []) as number[],
    platforms: {
      windows: Boolean(it.platforms?.windows),
      mac: Boolean(it.platforms?.mac),
      linux: Boolean(it.platforms?.steamos_linux),
    },
    steamDeck: DECK_LABEL[deck] ?? "unknown",
    steamDeckCode: deck,
    ...(rev ? { reviewPercent: rev.percent_positive, reviewCount: rev.review_count, reviewScore: rev.review_score_label } : {}),
    ...(it.release?.steam_release_date ? { releaseDate: it.release.steam_release_date } : {}),
    ...(po && po.final_price_in_cents !== undefined
      ? {
          price: {
            formatted: String(po.formatted_final_price ?? ""),
            finalCents: Number(po.final_price_in_cents),
            ...(po.original_price_in_cents !== undefined ? { originalCents: Number(po.original_price_in_cents) } : {}),
            discountPercent: Number(po.discount_pct ?? 0),
          },
        }
      : {}),
  };
}

export async function getStoreItems(
  ctx: Ctx,
  args: { appIds: number[]; country?: string; language?: string; includeReviews?: boolean; includePrices?: boolean },
): Promise<StoreItemSummary[]> {
  const unique = [...new Set(args.appIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  const out: StoreItemSummary[] = [];
  for (let i = 0; i < unique.length; i += BATCH_SIZE) {
    const chunk = unique.slice(i, i + BATCH_SIZE);
    const input = {
      ids: chunk.map((appid) => ({ appid })),
      context: { language: args.language ?? "english", country_code: (args.country ?? "US").toUpperCase() },
      data_request: {
        include_tag_count: 20,
        include_platforms: true,
        include_basic_info: true,
        include_release: true,
        include_reviews: args.includeReviews !== false,
        include_all_purchase_options: Boolean(args.includePrices),
      },
    };
    const r: any = await ctx.http.getJson(
      `${WEB}/IStoreBrowseService/GetItems/v1/`,
      { input_json: JSON.stringify(input) },
      { ttlMs: ctx.http.metadataTtlMs },
    );
    for (const it of (r?.response?.store_items ?? []) as any[]) {
      if (it?.success === 1 || it?.name) out.push(summarizeItem(it));
    }
  }
  return out;
}

/** Resolve user-supplied names against a Steam dictionary (exact match first, then substring). */
function resolveNames(queries: string[], entries: { id: number; name: string; internalName?: string }[]) {
  const resolved: { query: string; ids: number[]; matchedNames: string[] }[] = [];
  for (const q of queries) {
    const needle = q.trim().toLowerCase();
    if (!needle) continue;
    let hits = entries.filter(
      (e) => e.name.toLowerCase() === needle || e.internalName?.toLowerCase() === needle,
    );
    if (hits.length === 0) {
      hits = entries.filter(
        (e) => e.name.toLowerCase().includes(needle) || e.internalName?.toLowerCase().includes(needle),
      );
    }
    resolved.push({ query: q, ids: hits.map((h) => h.id), matchedNames: hits.map((h) => h.name) });
  }
  return resolved;
}

export interface LibraryFilterArgs {
  steamId?: string;
  includeFreeGames?: boolean;
  categories?: string[];
  tags?: string[];
  matchAll?: boolean;
  platform?: "windows" | "mac" | "linux";
  steamDeck?: "verified" | "playable";
  unplayed?: boolean;
  minHours?: number;
  maxHours?: number;
  isFree?: boolean;
  minReviewPercent?: number;
  sortBy?: "playtime" | "name" | "reviews";
  limit?: number;
  country?: string;
  language?: string;
}

async function applyMetadataFilters(
  ctx: Ctx,
  baseGames: { appid: number; name?: string; playtime_forever?: number }[],
  a: Omit<LibraryFilterArgs, "steamId" | "includeFreeGames">,
) {
  let games = baseGames.filter((g) => {
    const mins = Number(g.playtime_forever ?? 0);
    if (a.unplayed && mins > 0) return false;
    if (a.minHours !== undefined && mins < a.minHours * 60) return false;
    if (a.maxHours !== undefined && mins > a.maxHours * 60) return false;
    return true;
  });

  const needsStore =
    Boolean(a.categories?.length) ||
    Boolean(a.tags?.length) ||
    a.platform !== undefined ||
    a.steamDeck !== undefined ||
    a.isFree !== undefined ||
    a.minReviewPercent !== undefined ||
    a.sortBy === "reviews";

  const lang = a.language ?? "english";
  const [catDict, tagDict] = await Promise.all([
    a.categories?.length ? getCategories(ctx, lang) : Promise.resolve([]),
    a.tags?.length ? getTags(ctx, lang) : Promise.resolve([]),
  ]);
  const resolvedCategories = a.categories?.length ? resolveNames(a.categories, catDict) : [];
  const resolvedTags = a.tags?.length ? resolveNames(a.tags, tagDict) : [];

  const catNameById = new Map(catDict.map((c) => [c.id, c.name]));
  const tagNameById = new Map(tagDict.map((t) => [t.id, t.name]));

  let byId = new Map<number, StoreItemSummary>();
  if (needsStore && games.length > 0) {
    const items = await getStoreItems(ctx, {
      appIds: games.map((g) => g.appid),
      country: a.country,
      language: lang,
      includeReviews: true,
    });
    byId = new Map(items.map((it) => [it.appId, it]));
  }

  const matchAll = a.matchAll !== false;
  const filtered = games
    .map((g) => ({ owned: g, store: byId.get(g.appid) }))
    .filter(({ store }) => {
      if (!needsStore) return true;
      if (!store) return false;
      if (a.platform && !store.platforms[a.platform]) return false;
      if (a.steamDeck === "verified" && store.steamDeckCode < 3) return false;
      if (a.steamDeck === "playable" && store.steamDeckCode < 2) return false;
      if (a.isFree !== undefined && store.isFree !== a.isFree) return false;
      if (a.minReviewPercent !== undefined && (store.reviewPercent ?? 0) < a.minReviewPercent) return false;

      const catSet = new Set(store.categoryIds);
      const tagSet = new Set(store.tagIds);
      const checks = [
        ...resolvedCategories.map((rc) => rc.ids.some((id) => catSet.has(id))),
        ...resolvedTags.map((rt) => rt.ids.some((id) => tagSet.has(id))),
      ];
      if (checks.length > 0) {
        return matchAll ? checks.every(Boolean) : checks.some(Boolean);
      }
      return true;
    });

  const sortBy = a.sortBy ?? "playtime";
  filtered.sort((x, y) => {
    if (sortBy === "name") return (x.owned.name ?? x.store?.name ?? "").localeCompare(y.owned.name ?? y.store?.name ?? "");
    if (sortBy === "reviews") return (y.store?.reviewPercent ?? -1) - (x.store?.reviewPercent ?? -1);
    return Number(y.owned.playtime_forever ?? 0) - Number(x.owned.playtime_forever ?? 0);
  });

  const sliced = a.limit !== undefined ? filtered.slice(0, a.limit) : filtered;
  return {
    matchedCount: filtered.length,
    resolvedCategories: resolvedCategories.map((r) => ({ query: r.query, matched: r.matchedNames })),
    resolvedTags: resolvedTags.map((r) => ({ query: r.query, matched: r.matchedNames })),
    games: sliced.map(({ owned, store }) => ({
      appId: owned.appid,
      name: owned.name ?? store?.name ?? "",
      playtimeHours: Math.round((Number(owned.playtime_forever ?? 0) / 60) * 10) / 10,
      ...(store
        ? {
            isFree: store.isFree,
            platforms: store.platforms,
            steamDeck: store.steamDeck,
            reviewPercent: store.reviewPercent,
            reviewScore: store.reviewScore,
            categories: store.categoryIds.map((id) => catNameById.get(id)).filter(Boolean),
            tags: store.tagIds.map((id) => tagNameById.get(id)).filter(Boolean),
          }
        : {}),
    })),
  };
}

export async function filterLibrary(ctx: Ctx, a: LibraryFilterArgs) {
  const steamid = await resolveSteamId(ctx, a.steamId);
  const ownedRes: any = await ctx.http.getJson(
    `${WEB}/IPlayerService/GetOwnedGames/v1/`,
    {
      steamid,
      include_appinfo: 1,
      include_played_free_games: a.includeFreeGames === false ? 0 : 1,
    },
    { key: true },
  );
  const all = ((ownedRes?.response?.games ?? []) as any[]) as { appid: number; name?: string; playtime_forever?: number }[];
  const result = await applyMetadataFilters(ctx, all, a);
  return { totalOwned: all.length, ...result };
}

export async function findSharedGames(
  ctx: Ctx,
  a: Omit<LibraryFilterArgs, "steamId" | "unplayed" | "minHours" | "maxHours"> & { steamIds: string[]; includeDefaultUser?: boolean },
) {
  const inputs = a.includeDefaultUser && ctx.cfg.defaultSteamId ? [ctx.cfg.defaultSteamId, ...a.steamIds] : a.steamIds;
  const ids = [...new Set(await Promise.all(inputs.map((s) => resolveSteamId(ctx, s))))];
  if (ids.length < 2) throw new Error("Provide at least 2 distinct players to find shared games");

  const libs = await Promise.all(
    ids.map(async (steamid) => {
      const r: any = await ctx.http.getJson(
        `${WEB}/IPlayerService/GetOwnedGames/v1/`,
        { steamid, include_appinfo: 1, include_played_free_games: a.includeFreeGames === false ? 0 : 1 },
        { key: true },
      );
      return ((r?.response?.games ?? []) as any[]) as { appid: number; name?: string; playtime_forever?: number }[];
    }),
  );

  const otherSets = libs.slice(1).map((list) => new Set(list.map((g) => g.appid)));
  const shared = libs[0].filter((g) => otherSets.every((s) => s.has(g.appid)));
  const result = await applyMetadataFilters(ctx, shared, { ...a, sortBy: a.sortBy ?? "name" });
  return { players: ids, totalShared: shared.length, ...result };
}

export async function getWishlist(
  ctx: Ctx,
  a: { steamId?: string; onSaleOnly?: boolean; minDiscount?: number; country?: string; language?: string; limit?: number },
) {
  const steamid = await resolveSteamId(ctx, a.steamId);
  const r: any = await ctx.http.getJson(`${WEB}/IWishlistService/GetWishlist/v1/`, { steamid });
  const raw = (r?.response?.items ?? []) as { appid: number; priority: number; date_added: number }[];
  if (raw.length === 0) return { count: 0, items: [] };

  const storeItems = await getStoreItems(ctx, {
    appIds: raw.map((x) => x.appid),
    country: a.country,
    language: a.language,
    includeReviews: true,
    includePrices: true,
  });
  const byId = new Map(storeItems.map((it) => [it.appId, it]));

  const minDisc = a.minDiscount ?? (a.onSaleOnly ? 1 : 0);
  const items = raw
    .map((w) => {
      const s = byId.get(w.appid);
      return {
        appId: w.appid,
        name: s?.name ?? "",
        priority: w.priority,
        dateAdded: w.date_added,
        isFree: s?.isFree ?? false,
        price: s?.price?.formatted,
        discountPercent: s?.price?.discountPercent ?? 0,
        reviewPercent: s?.reviewPercent,
        reviewScore: s?.reviewScore,
        steamDeck: s?.steamDeck,
      };
    })
    .filter((it) => it.discountPercent >= minDisc);

  const sliced = a.limit !== undefined ? items.slice(0, a.limit) : items;
  return { count: items.length, items: sliced };
}

export async function getAchievementProgress(ctx: Ctx, a: { appId: number; steamId?: string; language?: string }) {
  const steamid = await resolveSteamId(ctx, a.steamId);
  const [playerRes, globalRes] = await Promise.all([
    ctx.http.getJson(
      `${WEB}/ISteamUserStats/GetPlayerAchievements/v1/`,
      { appid: a.appId, steamid, l: a.language ?? "english" },
      { key: true },
    ) as Promise<any>,
    ctx.http.getJson(
      `${WEB}/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/`,
      { gameid: a.appId },
      { ttlMs: ctx.http.metadataTtlMs },
    ).catch(() => null) as Promise<any>,
  ]);

  const stats = playerRes?.playerstats;
  const achs = (stats?.achievements ?? []) as { apiname: string; achieved: number; unlocktime: number; name?: string; description?: string }[];
  const globalMap = new Map<string, number>(
    ((globalRes?.achievementpercentages?.achievements ?? []) as { name: string; percent: number }[]).map((g) => [g.name, Number(g.percent)]),
  );

  const enriched = achs.map((x) => ({
    apiName: x.apiname,
    name: x.name ?? x.apiname,
    description: x.description,
    achieved: x.achieved === 1,
    unlockTime: x.unlocktime,
    globalPercent: globalMap.get(x.apiname),
  }));
  const unlocked = enriched.filter((x) => x.achieved);
  const locked = enriched
    .filter((x) => !x.achieved)
    .sort((x, y) => (y.globalPercent ?? -1) - (x.globalPercent ?? -1));

  return {
    gameName: stats?.gameName,
    unlockedCount: unlocked.length,
    totalCount: enriched.length,
    completionPercent: enriched.length ? Math.round((unlocked.length / enriched.length) * 1000) / 10 : 0,
    rarestUnlocked: unlocked.sort((x, y) => (x.globalPercent ?? 101) - (y.globalPercent ?? 101)).slice(0, 5),
    easiestRemaining: locked.slice(0, 5),
  };
}

function defaultSteamRoots(): string[] {
  const home = os.homedir();
  if (process.platform === "win32") {
    return [
      path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam"),
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Steam"),
    ];
  }
  if (process.platform === "darwin") return [path.join(home, "Library", "Application Support", "Steam")];
  return [path.join(home, ".local", "share", "Steam"), path.join(home, ".steam", "steam")];
}

export function parseVdfKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /"([^"]+)"\s+"([^"]*)"/g;
  for (const m of text.matchAll(re)) out[m[1]] = m[2];
  return out;
}

export async function getInstalledGames(ctx: Ctx, a: { steamRoot?: string } = {}) {
  if (!ctx.allowLocalFs || process.env.VERCEL) {
    throw new Error("getInstalledGames is only available when running locally via stdio");
  }
  const roots = a.steamRoot ? [a.steamRoot] : defaultSteamRoots();
  const steamDir = roots.find((r) => fs.existsSync(path.join(r, "steamapps", "libraryfolders.vdf")));
  if (!steamDir) throw new Error("Could not find Steam libraryfolders.vdf on this machine");

  const vdf = fs.readFileSync(path.join(steamDir, "steamapps", "libraryfolders.vdf"), "utf8");
  const libPaths = new Set<string>([steamDir]);
  for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
    libPaths.add(m[1].replace(/\\\\/g, "\\"));
  }

  const games: { appId: number; name: string; sizeOnDiskBytes: number; libraryPath: string; lastUpdated: number }[] = [];
  for (const lib of libPaths) {
    const appsDir = path.join(lib, "steamapps");
    if (!fs.existsSync(appsDir)) continue;
    for (const file of fs.readdirSync(appsDir)) {
      if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
      const kv = parseVdfKeyValues(fs.readFileSync(path.join(appsDir, file), "utf8"));
      const appId = Number(kv.appid);
      if (!appId) continue;
      games.push({
        appId,
        name: kv.name ?? "",
        sizeOnDiskBytes: Number(kv.SizeOnDisk ?? 0),
        libraryPath: lib,
        lastUpdated: Number(kv.LastUpdated ?? 0),
      });
    }
  }
  games.sort((x, y) => x.name.localeCompare(y.name));
  return { count: games.length, games };
}
