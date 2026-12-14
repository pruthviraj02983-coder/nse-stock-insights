import test from "node:test";
import assert from "node:assert/strict";
import { analyzeStock, forecastPrice, rankStocks } from "../src/analysis.mjs";

function makePriceData({ rising = true, fastRise = false } = {}) {
  const closes = Array.from({ length: 300 }, (_, index) => (
    fastRise ? 100 * (1.01 ** index) : rising ? 100 + index * 0.4 : 220 - index * 0.3
  ));
  const now = Math.floor(Date.now() / 1000);
  return {
    chart: {
      result: [{
        meta: {
          regularMarketPrice: closes.at(-1),
          regularMarketTime: now,
          chartPreviousClose: closes.at(-2),
          fiftyTwoWeekHigh: Math.max(...closes),
          fiftyTwoWeekLow: Math.min(...closes),
        },
        timestamp: closes.map((_, index) => now - (closes.length - index) * 86400),
        indicators: { quote: [{ close: closes }] },
      }],
    },
  };
}

function makeFinancialData() {
  const metrics = {
    annualNetIncome: [100, 120],
    annualOperatingIncome: [200, 240],
    annualTotalDebt: [100, 100],
    annualStockholdersEquity: [200, 250],
    annualOperatingCashFlow: [160, 190],
    annualFreeCashFlow: [80, 110],
  };
  return {
    timeseries: {
      result: Object.entries(metrics).map(([name, values]) => ({
        [name]: values.map((value, index) => ({
          asOfDate: `${2024 + index}-03-31`,
          reportedValue: { raw: value },
        })),
      })),
    },
  };
}

test("analyzes historical prices and annual fundamentals into separate horizon scores", () => {
  const stock = analyzeStock({
    company: { symbol: "SAMPLE", name: "Sample Limited", industry: "Technology" },
    priceData: makePriceData(),
    financialData: makeFinancialData(),
  });

  assert.equal(stock.available, true);
  assert.ok(stock.shortTermScore > 50);
  assert.ok(stock.longTermScore > 50);
  assert.equal(stock.fundamentalSignals.debtToEquity, 0.4);
  assert.equal(stock.metrics.history.length, 300);
  assert.ok(Math.abs(stock.fundamentalSignals.netIncomeGrowth - 20) < 1e-8);
  assert.equal(stock.shortTermDetails.evidence, 4);
  assert.equal(stock.shortTermDetails.baseScore, 50);
  assert.equal(stock.shortTermDetails.factors[0].label, "1-month price change");
  assert.equal(stock.longTermDetails.fundamentalEvidence, 4);
  assert.ok(stock.longTermDetails.factors.every((factor) => typeof factor.explanation === "string"));
  assert.equal(stock.resilienceWatch.eligible, false);
});

test("does not invent a long-term score when too few fundamental indicators exist", () => {
  const stock = analyzeStock({
    company: { symbol: "SAMPLE", name: "Sample Limited", industry: "Technology" },
    priceData: makePriceData(),
    financialData: null,
  });

  assert.equal(stock.available, true);
  assert.equal(stock.longTermScore, null);
  assert.equal(stock.fundamentalSignals.evidence, 1);
  assert.equal(stock.fundamentalScore, null);
  assert.equal(stock.resilienceWatch.eligible, false);
});

test("flags strong annual fundamentals with a weak share price without claiming a recovery", () => {
  const stock = analyzeStock({
    company: { symbol: "SAMPLE", name: "Sample Limited", industry: "Technology" },
    priceData: makePriceData({ rising: false }),
    financialData: makeFinancialData(),
  });

  assert.ok(stock.fundamentalScore >= 65);
  assert.equal(stock.resilienceWatch.eligible, true);
  assert.ok(stock.resilienceWatch.priceWeakness.length > 0);
  assert.match(stock.resilienceWatch.status, /not a recovery prediction/);
  assert.equal(stock.longTermDetails.factors.at(-1).label, "Price vs 200-day average");
});

test("explains a capped 100 score with its uncapped raw total and factor contributions", () => {
  const priceData = makePriceData({ fastRise: true });
  const stock = analyzeStock({
    company: { symbol: "SAMPLE", name: "Sample Limited", industry: "Technology" },
    priceData,
    financialData: makeFinancialData(),
  });

  assert.equal(stock.shortTermScore, 100);
  assert.ok(stock.shortTermDetails.rawScore > 100);
  assert.equal(stock.shortTermDetails.factors[0].contribution, 20);
  assert.equal(stock.shortTermDetails.factors[1].contribution, 25);
  assert.match(stock.shortTermDetails.factors[0].observed, /close ₹.*provider price ₹/);

  const financialData = makeFinancialData();
  for (const [metric, values] of [["annualNetIncome", [100, 1000]], ["annualOperatingIncome", [200, 2000]]]) {
    const series = financialData.timeseries.result.find((item) => item[metric]);
    series[metric].forEach((item, index) => {
      item.reportedValue.raw = values[index];
    });
  }
  const longTerm = analyzeStock({
    company: { symbol: "SAMPLE", name: "Sample Limited", industry: "Technology" },
    priceData,
    financialData,
  });
  assert.equal(longTerm.longTermScore, 100);
  assert.ok(longTerm.longTermDetails.rawScore > 100);
});

test("does not label a weak-price company resilient with only two annual financial factors", () => {
  const data = makeFinancialData();
  data.timeseries.result = data.timeseries.result.filter((item) => (
    item.annualNetIncome || item.annualFreeCashFlow
  ));
  const stock = analyzeStock({
    company: { symbol: "SAMPLE", name: "Sample Limited", industry: "Technology" },
    priceData: makePriceData({ rising: false }),
    financialData: data,
  });

  assert.equal(stock.longTermDetails.fundamentalEvidence, 2);
  assert.equal(stock.fundamentalScore, 64);
  assert.equal(stock.resilienceWatch.eligible, false);
});

test("keeps a no-change baseline when drift has no out-of-sample benefit", () => {
  const prices = Array.from({ length: 500 }, () => 100);
  const forecast = forecastPrice(prices, 100, 21);

  assert.equal(forecast.available, true);
  assert.equal(forecast.model, "random-walk");
  assert.equal(forecast.pointForecast, 100);
  assert.equal(forecast.historicalErrorRange.low, 100);
  assert.equal(forecast.historicalErrorRange.high, 100);
  assert.equal(forecast.validation.folds, 10);
  assert.equal(forecast.validation.totalForwardFolds, 12);
  assert.equal(forecast.validation.warmupFolds, 2);
  assert.equal(forecast.validation.randomWalkMapePct, 0);
});

test("uses damped drift only when it improves rolling forward-test error", () => {
  const prices = Array.from({ length: 500 }, (_, index) => 100 * (1.01 ** index));
  const forecast = forecastPrice(prices, prices.at(-1), 21);

  assert.equal(forecast.available, true);
  assert.equal(forecast.model, "damped-drift");
  assert.ok(forecast.pointForecast > prices.at(-1));
  assert.ok(forecast.validation.dampedDriftMapePct < forecast.validation.randomWalkMapePct);
  assert.ok(forecast.historicalErrorRange.low < forecast.historicalErrorRange.high);
});

test("does not publish a short-term forecast without enough non-overlapping validation folds", () => {
  const forecast = forecastPrice(Array.from({ length: 200 }, () => 100), 100, 21);
  assert.equal(forecast.available, false);
  assert.equal(forecast.validationFolds, 3);
  assert.match(forecast.reason, /at least 5 non-overlapping/);
});

test("rankings exclude unavailable stocks and scores missing for the selected horizon", () => {
  const candidates = [
    { available: true, shortTermScore: 60, longTermScore: null },
    { available: true, shortTermScore: 80, longTermScore: 50 },
    { available: false, shortTermScore: 100, longTermScore: 100 },
  ];

  assert.deepEqual(rankStocks(candidates, "short"), [candidates[1], candidates[0]]);
  assert.deepEqual(rankStocks(candidates, "long"), [candidates[1]]);
});
