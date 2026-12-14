import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeStock, rankStocks } from "./src/analysis.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT) || 4173;
const INDEX_CSV_URL = "https://niftyindices.com/IndexConstituent/ind_niftylargemidcap250list.csv";
const YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart";
const YAHOO_FINANCIALS_URL = "https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries";
const NEWS_URL = "https://news.google.com/rss/search";
const FINANCIAL_TYPES = [
  "annualOperatingIncome",
  "annualNetIncome",
  "annualTotalDebt",
  "annualStockholdersEquity",
  "annualOperatingCashFlow",
  "annualFreeCashFlow",
].join(",");
const CACHE_MS = 15 * 60 * 1000;
const MAX_CONCURRENCY = 8;

let universeCache;
let screenCache;
let screenRefresh;

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

function csvRows(csv) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (character === '"' && quoted && csv[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && csv[index + 1] === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  if (cell || row.length) {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
  }
  return rows;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "NSEStockInsights/1.0 (local educational dashboard)",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`Data provider returned HTTP ${response.status}`);
  return response.json();
}

async function getUniverse() {
  if (universeCache && Date.now() - universeCache.loadedAt < 24 * 60 * 60 * 1000) {
    return universeCache;
  }
  const response = await fetch(INDEX_CSV_URL, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; NSEStockInsights/1.0)" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`NIFTY index list returned HTTP ${response.status}`);
  const rows = csvRows(await response.text());
  const header = rows.shift()?.map((value) => value.toLowerCase());
  const symbolIndex = header?.indexOf("symbol") ?? -1;
  const nameIndex = header?.indexOf("company name") ?? -1;
  const industryIndex = header?.indexOf("industry") ?? -1;
  if (symbolIndex < 0 || nameIndex < 0) throw new Error("The index constituents file has an unexpected format.");

  const companies = rows.map((row) => ({
    symbol: row[symbolIndex],
    name: row[nameIndex],
    industry: industryIndex >= 0 ? row[industryIndex] : "Not classified",
  })).filter((company) => /^[A-Z0-9&-]+$/.test(company.symbol));

  if (companies.length !== 250) {
    throw new Error(`Expected 250 NIFTY LargeMidcap constituents, received ${companies.length}.`);
  }
  universeCache = { companies, loadedAt: Date.now() };
  return universeCache;
}

async function mapWithLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await mapper(items[index]);
      } catch (error) {
        results[index] = { available: false, company: items[index], error: error.message };
      }
    }
  }));
  return results;
}

async function getStock(company) {
  const yahooSymbol = `${company.symbol}.NS`;
  const period1 = Math.floor(Date.now() / 1000) - 2 * 366 * 24 * 60 * 60;
  const period2 = Math.floor(Date.now() / 1000);
  const chartUrl = `${YAHOO_CHART_URL}/${encodeURIComponent(yahooSymbol)}?period1=${period1}&period2=${period2}&interval=1d`;
  const fundamentalsUrl = `${YAHOO_FINANCIALS_URL}/${encodeURIComponent(yahooSymbol)}?symbol=${encodeURIComponent(yahooSymbol)}&type=${encodeURIComponent(FINANCIAL_TYPES)}&merge=false&period1=${period1}&period2=${period2}`;
  const [priceData, financialResult] = await Promise.all([
    fetchJson(chartUrl),
    fetchJson(fundamentalsUrl)
      .then((data) => ({ data, error: null }))
      .catch((error) => ({ data: null, error: error.message })),
  ]);
  return analyzeStock({
    company,
    priceData,
    financialData: financialResult.data,
    financialError: financialResult.error,
  });
}

async function getScreen(forceRefresh = false) {
  if (!forceRefresh && screenCache && Date.now() - screenCache.loadedAt < CACHE_MS) {
    return screenCache;
  }
  if (screenRefresh) return screenRefresh;

  screenRefresh = (async () => {
    const universe = await getUniverse();
    const stocks = await mapWithLimit(universe.companies, MAX_CONCURRENCY, getStock);
    const availableCount = stocks.filter((stock) => stock.available).length;
    const screen = {
      stocks,
      universe: {
        name: "NIFTY LargeMidcap 250",
        count: universe.companies.length,
        availableCount,
        failedCount: universe.companies.length - availableCount,
        fundamentalsAvailableCount: stocks.filter((stock) => stock.available && stock.fundamentalsAvailable).length,
        fundamentalsFailedCount: stocks.filter((stock) => stock.available && stock.fundamentalsError).length,
      },
      lastUpdated: new Date().toISOString(),
      marketDataNotice: "Free Yahoo Finance data can be delayed, incomplete, or rate-limited; it is not an exchange-authorized real-time feed.",
    };
    screenCache = { ...screen, loadedAt: Date.now() };
    return screenCache;
  })();

  try {
    return await screenRefresh;
  } finally {
    screenRefresh = null;
  }
}

function decodeXml(value) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseNews(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 8).map((match) => {
    const field = (tag) => {
      const value = match[1].match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] ?? "";
      return decodeXml(value.replace(/<[^>]+>/g, "").trim());
    };
    return {
      title: field("title"),
      link: field("link"),
      publishedAt: field("pubDate"),
      source: field("source"),
    };
  }).filter((item) => item.title && /^https?:\/\//i.test(item.link));
}

async function serveNews(response, url) {
  const symbol = url.searchParams.get("symbol")?.toUpperCase();
  if (!symbol || !/^[A-Z0-9&-]+$/.test(symbol)) {
    return sendJson(response, 400, { error: "A valid NSE symbol is required." });
  }
  const universe = await getUniverse();
  const company = universe.companies.find((item) => item.symbol === symbol);
  if (!company) return sendJson(response, 404, { error: "Company is not in the current index constituents." });

  const query = encodeURIComponent(`${company.name} NSE India`);
  const newsUrl = `${NEWS_URL}?q=${query}&hl=en-IN&gl=IN&ceid=IN:en`;
  const newsResponse = await fetch(newsUrl, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; NSEStockInsights/1.0)" },
    signal: AbortSignal.timeout(12000),
  });
  if (!newsResponse.ok) throw new Error(`News provider returned HTTP ${newsResponse.status}`);
  return sendJson(response, 200, { company, items: parseNews(await newsResponse.text()) });
}

async function serveStatic(response, pathname) {
  const relativePath = pathname === "/" ? "public/index.html" : `public${pathname}`;
  const filePath = normalize(join(ROOT, relativePath));
  if (!filePath.startsWith(join(ROOT, "public"))) {
    response.writeHead(403);
    return response.end("Forbidden");
  }
  try {
    const body = await readFile(filePath);
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".svg": "image/svg+xml",
    };
    response.writeHead(200, {
      "Content-Type": types[extname(filePath)] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
  try {
    if (url.pathname === "/api/screen" && request.method === "GET") {
      const data = await getScreen(url.searchParams.get("refresh") === "1");
      return sendJson(response, 200, {
        stocks: data.stocks,
        universe: data.universe,
        lastUpdated: data.lastUpdated,
        marketDataNotice: data.marketDataNotice,
      });
    }
    if (url.pathname === "/api/news" && request.method === "GET") {
      return await serveNews(response, url);
    }
    if (url.pathname.startsWith("/api/")) {
      return sendJson(response, 404, { error: "API route not found." });
    }
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" });
      return response.end("Method not allowed");
    }
    return await serveStatic(response, decodeURIComponent(url.pathname));
  } catch (error) {
    console.error(`[${new Date().toISOString()}] ${url.pathname}:`, error);
    return sendJson(response, 502, { error: error.message || "An upstream data request failed." });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`NSE Stock Insights is running at http://127.0.0.1:${PORT}`);
  console.log("This local dashboard is for research and education, not investment advice.");
});
