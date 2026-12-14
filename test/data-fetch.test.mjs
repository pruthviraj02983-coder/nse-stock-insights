import test from "node:test";
import assert from "node:assert/strict";
import { fetchJson } from "../src/data-fetch.mjs";

function makeResponse(status, body = "", headers = {}) {
  return new Response(body, { status, headers });
}

test("retries one rate-limited request after Retry-After", async () => {
  let requests = 0;
  const delays = [];
  const result = await fetchJson("https://example.test/quote", {
    fetchImpl: async () => {
      requests += 1;
      return requests === 1
        ? makeResponse(429, "", { "retry-after": "2" })
        : makeResponse(200, '{"price":123}', { "content-type": "application/json" });
    },
    sleepImpl: async (delay) => delays.push(delay),
    random: () => 0,
  });

  assert.equal(requests, 2);
  assert.deepEqual(delays, [2000]);
  assert.deepEqual(result, { price: 123 });
});

test("does not retry a rate-limited request more than once", async () => {
  let requests = 0;
  await assert.rejects(
    fetchJson("https://example.test/quote", {
      fetchImpl: async () => {
        requests += 1;
        return makeResponse(429, "", { "retry-after": "0" });
      },
      sleepImpl: async () => {},
      random: () => 0,
    }),
    /Yahoo Finance returned HTTP 429/,
  );
  assert.equal(requests, 2);
});

test("does not retry before a long Retry-After interval", async () => {
  let requests = 0;
  await assert.rejects(
    fetchJson("https://example.test/quote", {
      fetchImpl: async () => {
        requests += 1;
        return makeResponse(429, "", { "retry-after": "30" });
      },
      sleepImpl: async () => assert.fail("Long Retry-After must not be shortened"),
      random: () => 0,
    }),
    /automatic retry skipped/,
  );
  assert.equal(requests, 1);
});

test("does not retry other HTTP errors", async () => {
  let requests = 0;
  await assert.rejects(
    fetchJson("https://example.test/quote", {
      fetchImpl: async () => {
        requests += 1;
        return makeResponse(500);
      },
    }),
    /Yahoo Finance returned HTTP 500/,
  );
  assert.equal(requests, 1);
});
