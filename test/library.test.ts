import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { SteamHttp } from "../src/steam/http.js";

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

const CATEGORIES = [
  { categoryid: 2, type: 1, internal_name: "Single-player", display_name: "Single-player" },
  { categoryid: 9, type: 1, internal_name: "Co-op", display_name: "Co-op" },
  { categoryid: 28, type: 2, internal_name: "Full controller support", display_name: "Full controller support" },
  { categoryid: 49, type: 1, internal_name: "PvP", display_name: "PvP" },
];

const TAGS = [
  { tagid: 1743, name: "Fighting" },
  { tagid: 4736, name: "2D Fighter" },
  { tagid: 122, name: "RPG" },
  { tagid: 1663, name: "FPS" },
];

const ITEMS: Record<number, any> = {
  1364780: {
    id: 1364780, appid: 1364780, success: 1, name: "Street Fighter 6", is_free: false,
    tagids: [1743, 4736],
    categories: { supported_player_categoryids: [2, 49], feature_categoryids: [28] },
    platforms: { windows: true, mac: false, steamos_linux: true, steam_deck_compat_category: 3 },
    reviews: { summary_filtered: { percent_positive: 86, review_count: 35000, review_score_label: "Very Positive" } },
    best_purchase_option: { final_price_in_cents: "2999", original_price_in_cents: "5999", formatted_final_price: "$29.99", discount_pct: 50 },
  },
  389730: {
    id: 389730, appid: 389730, success: 1, name: "TEKKEN 7", is_free: false,
    tagids: [1743],
    categories: { supported_player_categoryids: [2, 49], feature_categoryids: [28] },
    platforms: { windows: true, mac: false, steamos_linux: false, steam_deck_compat_category: 2 },
    reviews: { summary_filtered: { percent_positive: 82, review_count: 60000, review_score_label: "Very Positive" } },
    best_purchase_option: { final_price_in_cents: "3999", formatted_final_price: "$39.99", discount_pct: 0 },
  },
  1091500: {
    id: 1091500, appid: 1091500, success: 1, name: "Cyberpunk 2077", is_free: false,
    tagids: [122],
    categories: { supported_player_categoryids: [2], feature_categoryids: [28] },
    platforms: { windows: true, mac: true, steamos_linux: true, steam_deck_compat_category: 3 },
    reviews: { summary_filtered: { percent_positive: 91, review_count: 500000, review_score_label: "Very Positive" } },
  },
  550: {
    id: 550, appid: 550, success: 1, name: "Left 4 Dead 2", is_free: false,
    tagids: [1663],
    categories: { supported_player_categoryids: [9, 49], feature_categoryids: [] },
    platforms: { windows: true, mac: true, steamos_linux: true, steam_deck_compat_category: 3 },
    reviews: { summary_filtered: { percent_positive: 97, review_count: 700000, review_score_label: "Overwhelmingly Positive" } },
  },
};

function makeMockFetch(calls: string[] = []) {
  return (async (input: any) => {
    const u = new URL(String(input));
    calls.push(u.pathname);
    if (u.pathname.includes("GetStoreCategories")) return json({ response: { categories: CATEGORIES } });
    if (u.pathname.includes("GetTagList")) return json({ response: { tags: TAGS } });
    if (u.pathname.includes("GetItems")) {
      const parsed = JSON.parse(u.searchParams.get("input_json") ?? "{}");
      const ids = ((parsed.ids ?? []) as { appid: number }[]).map((x) => x.appid);
      return json({
        response: {
          store_items: ids.map((id) => ITEMS[id] ?? { id, appid: id, success: 1, name: `App ${id}`, tagids: [], categories: {}, platforms: {} }),
        },
      });
    }
    if (u.pathname.includes("GetOwnedGames")) {
      const sid = u.searchParams.get("steamid");
      if (sid === "76561198000000002") {
        return json({
          response: {
            games: [
              { appid: 550, name: "Left 4 Dead 2", playtime_forever: 600 },
              { appid: 1364780, name: "Street Fighter 6", playtime_forever: 120 },
            ],
          },
        });
      }
      return json({
        response: {
          games: [
            { appid: 1364780, name: "Street Fighter 6", playtime_forever: 3816 },
            { appid: 389730, name: "TEKKEN 7", playtime_forever: 0 },
            { appid: 1091500, name: "Cyberpunk 2077", playtime_forever: 1200 },
            { appid: 550, name: "Left 4 Dead 2", playtime_forever: 300 },
          ],
        },
      });
    }
    if (u.pathname.includes("GetWishlist")) {
      return json({
        response: {
          items: [
            { appid: 1364780, priority: 1, date_added: 1700000000 },
            { appid: 389730, priority: 2, date_added: 1700000100 },
          ],
        },
      });
    }
    if (u.pathname.includes("GetPlayerAchievements")) {
      return json({
        playerstats: {
          gameName: "Street Fighter 6",
          achievements: [
            { apiname: "FIRST_WIN", achieved: 1, unlocktime: 1700000000, name: "First Win" },
            { apiname: "MASTER_RANK", achieved: 1, unlocktime: 1700000500, name: "Master" },
            { apiname: "STORY_END", achieved: 0, unlocktime: 0, name: "World Tour" },
            { apiname: "RARE_GRIND", achieved: 0, unlocktime: 0, name: "1000 Matches" },
          ],
        },
      });
    }
    if (u.pathname.includes("GetGlobalAchievementPercentagesForApp")) {
      return json({
        achievementpercentages: {
          achievements: [
            { name: "FIRST_WIN", percent: 80.5 },
            { name: "MASTER_RANK", percent: 2.1 },
            { name: "STORY_END", percent: 45.0 },
            { name: "RARE_GRIND", percent: 1.2 },
          ],
        },
      });
    }
    return json({});
  }) as typeof fetch;
}

async function exec(code: string, opts: { allowLocalFs?: boolean; calls?: string[] } = {}) {
  const config = loadConfig({ STEAM_API_KEY: "SECRET", STEAM_ID: "76561198000000001" } as any);
  const server = createServer({ config, fetcher: makeMockFetch(opts.calls), allowLocalFs: opts.allowLocalFs });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "lib-test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const r: any = await client.callTool({ name: "execute_code", arguments: { code } });
  await client.close();
  return { isError: r.isError, body: JSON.parse(r.content[0].text) };
}

describe("library filtering & store metadata", () => {
  it("filters library by tag name ('Fighting') and category ('Full controller support')", async () => {
    const { isError, body } = await exec(`
      return await steam.filterLibrary({
        tags: ["Fighting"],
        categories: ["Full controller support"],
        sortBy: "playtime"
      });
    `);
    expect(isError).toBeFalsy();
    expect(body.result.totalOwned).toBe(4);
    expect(body.result.matchedCount).toBe(2);
    expect(body.result.games.map((g: any) => g.name)).toEqual(["Street Fighter 6", "TEKKEN 7"]);
    expect(body.result.games[0].tags).toContain("Fighting");
    expect(body.result.games[0].categories).toContain("Full controller support");
  });

  it("supports steamDeck, platform, unplayed, and matchAll:false filters", async () => {
    const deck = await exec(`return await steam.filterLibrary({ steamDeck: "verified", platform: "mac" });`);
    expect(deck.body.result.games.map((g: any) => g.name)).toEqual(["Cyberpunk 2077", "Left 4 Dead 2"]);

    const unplayed = await exec(`return await steam.filterLibrary({ unplayed: true });`);
    expect(unplayed.body.result.games.map((g: any) => g.name)).toEqual(["TEKKEN 7"]);

    const orTags = await exec(`return await steam.filterLibrary({ tags: ["RPG", "FPS"], matchAll: false, sortBy: "reviews" });`);
    expect(orTags.body.result.games.map((g: any) => g.name)).toEqual(["Left 4 Dead 2", "Cyberpunk 2077"]);
  });

  it("batches >100 appIds cleanly in store.getItems", async () => {
    const calls: string[] = [];
    const { isError, body } = await exec(
      `const ids = Array.from({length: 150}, (_, i) => i + 1); return (await store.getItems({ appIds: ids })).length;`,
      { calls },
    );
    expect(isError).toBeFalsy();
    expect(body.result).toBe(150);
    expect(calls.filter((p) => p.includes("GetItems"))).toHaveLength(2);
  });
});

describe("shared games, wishlist & achievements", () => {
  it("finds shared games between players filtered by category", async () => {
    const { isError, body } = await exec(`
      return await steam.findSharedGames({
        steamIds: ["76561198000000002"],
        includeDefaultUser: true,
        categories: ["Co-op"]
      });
    `);
    expect(isError).toBeFalsy();
    expect(body.result.totalShared).toBe(2);
    expect(body.result.games.map((g: any) => g.name)).toEqual(["Left 4 Dead 2"]);
  });

  it("enriches wishlist and filters to items on sale", async () => {
    const { isError, body } = await exec(`return await steam.getWishlist({ onSaleOnly: true });`);
    expect(isError).toBeFalsy();
    expect(body.result.count).toBe(1);
    expect(body.result.items[0]).toMatchObject({ appId: 1364780, discountPercent: 50, price: "$29.99" });
  });

  it("computes achievement completion, rarest unlocked, and easiest remaining", async () => {
    const { isError, body } = await exec(`return await steam.getAchievementProgress({ appId: 1364780 });`);
    expect(isError).toBeFalsy();
    expect(body.result.completionPercent).toBe(50);
    expect(body.result.rarestUnlocked[0].apiName).toBe("MASTER_RANK");
    expect(body.result.easiestRemaining[0].apiName).toBe("STORY_END");
  });
});

describe("local installed games & metadata cache", () => {
  it("reads installed games from VDF/ACF when allowLocalFs is true, and blocks when false", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "steam-local-"));
    const apps = path.join(dir, "steamapps");
    fs.mkdirSync(apps, { recursive: true });
    fs.writeFileSync(path.join(apps, "libraryfolders.vdf"), `"libraryfolders" { "0" { "path" "${dir.replace(/\\/g, "\\\\")}" } }`);
    fs.writeFileSync(
      path.join(apps, "appmanifest_1364780.acf"),
      `"AppState"\n{\n\t"appid"\t\t"1364780"\n\t"name"\t\t"Street Fighter 6"\n\t"SizeOnDisk"\t\t"65000000000"\n}`,
    );
    try {
      const ok = await exec(`return await steam.getInstalledGames({ steamRoot: ${JSON.stringify(dir)} });`, { allowLocalFs: true });
      expect(ok.isError).toBeFalsy();
      expect(ok.body.result.count).toBe(1);
      expect(ok.body.result.games[0]).toMatchObject({ appId: 1364780, name: "Street Fighter 6" });

      const denied = await exec(`return await steam.getInstalledGames({ steamRoot: ${JSON.stringify(dir)} });`, { allowLocalFs: false });
      expect(denied.isError).toBe(true);
      expect(denied.body.error).toContain("stdio");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caches static metadata longer than short-lived player calls", async () => {
    const calls: string[] = [];
    const h = new SteamHttp("k", 1, makeMockFetch(calls)); // 1ms default TTL, 1h metadata TTL
    await h.getJson("https://api.steampowered.com/IStoreService/GetTagList/v1/", {}, { ttlMs: h.metadataTtlMs });
    await new Promise((r) => setTimeout(r, 15));
    await h.getJson("https://api.steampowered.com/IStoreService/GetTagList/v1/", {}, { ttlMs: h.metadataTtlMs });
    expect(calls).toHaveLength(1);
  });
});
