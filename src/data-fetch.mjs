const DEFAULT_RETRY_DELAY_MS = 1000;
const MAX_AUTOMATIC_RETRY_AFTER_MS = 10000;
const RETRY_JITTER_MS = 250;

function retryAfterMilliseconds(value) {
  if (!value) return DEFAULT_RETRY_DELAY_MS;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && value.trim() !== "") {
    return Math.max(0, seconds * 1000);
  }

  const retryAt = Date.parse(value);
  return Number.isFinite(retryAt)
    ? Math.max(0, retryAt - Date.now())
    : DEFAULT_RETRY_DELAY_MS;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function fetchJson(url, {
  fetchImpl = fetch,
  sleepImpl = sleep,
  random = Math.random,
} = {}) {
  let retried = false;

  while (true) {
    const response = await fetchImpl(url, {
      headers: {
        "User-Agent": "NSEStockInsights/1.0 (educational research dashboard)",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(12000),
    });

    if (response.status === 429 && !retried) {
      const delay = retryAfterMilliseconds(response.headers.get("retry-after"));
      await response.body?.cancel();
      if (delay > MAX_AUTOMATIC_RETRY_AFTER_MS) {
        throw new Error(`Yahoo Finance returned HTTP 429; automatic retry skipped because Retry-After is ${Math.ceil(delay / 1000)} seconds.`);
      }

      await sleepImpl(delay + Math.floor(random() * RETRY_JITTER_MS));
      retried = true;
      continue;
    }

    if (!response.ok) throw new Error(`Yahoo Finance returned HTTP ${response.status}`);
    return response.json();
  }
}
