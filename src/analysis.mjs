const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function average(values) {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((total, value) => total + value, 0) / valid.length : null;
}

function changePercent(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) {
    return null;
  }
  return ((current / previous) - 1) * 100;
}

function growthPercent(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) {
    return null;
  }
  return changePercent(current, previous);
}

function toAnnualSeries(series, metric) {
  const rows = [];
  for (const result of series?.result ?? []) {
    const values = result[metric];
    if (!Array.isArray(values)) continue;

    for (const item of values) {
      const value = item?.reportedValue?.raw;
      if (Number.isFinite(value)) {
        rows.push({ date: item.asOfDate, value });
      }
    }
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

function calculateVolatility(closes) {
  const returns = [];
  for (let index = 1; index < closes.length; index += 1) {
    const previous = closes[index - 1];
    if (previous > 0) returns.push((closes[index] / previous) - 1);
  }
  if (returns.length < 20) return null;

  const mean = average(returns);
  const variance = average(returns.map((value) => (value - mean) ** 2));
  return Math.sqrt(variance * 252) * 100;
}

function percentile(values, percentileValue) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * percentileValue;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const weight = position - lowerIndex;
  return sorted[lowerIndex] * (1 - weight) + sorted[upperIndex] * weight;
}

function dampedDailyDrift(closes, endIndex) {
  const firstIndex = Math.max(0, endIndex - 126);
  const returns = [];
  for (let index = firstIndex + 1; index <= endIndex; index += 1) {
    const previous = closes[index - 1];
    const current = closes[index];
    if (previous > 0 && current > 0) returns.push(Math.log(current / previous));
  }
  if (returns.length < 60) return 0;

  const ordered = [...returns].sort((a, b) => a - b);
  const trim = Math.floor(ordered.length * 0.1);
  const trimmed = ordered.slice(trim, Math.max(trim + 1, ordered.length - trim));
  return average(trimmed) * 0.5;
}

function forecastFromModel(closes, currentPrice, horizon, model, endIndex = closes.length - 1) {
  if (model === "damped-drift") {
    return currentPrice * Math.exp(dampedDailyDrift(closes, endIndex) * horizon);
  }
  return currentPrice;
}

export function forecastPrice(closes, currentPrice, horizonSessions) {
  const trainingWindow = 126;
  const maxFolds = 12;
  const finalIndex = closes.length - 1;
  const foldCount = Math.min(
    maxFolds,
    Math.max(0, Math.floor((finalIndex - trainingWindow) / horizonSessions)),
  );
  if (foldCount < 5 || !Number.isFinite(currentPrice) || currentPrice <= 0) {
    return {
      available: false,
      horizonSessions,
      reason: `Not enough history for at least 5 non-overlapping ${horizonSessions}-session forward tests after a ${trainingWindow}-session training window.`,
      validationFolds: foldCount,
    };
  }

  const firstOrigin = finalIndex - (foldCount * horizonSessions);
  const allErrors = {
    "random-walk": [],
    "damped-drift": [],
  };
  const testErrors = {
    "random-walk": [],
    "damped-drift": [],
  };
  const selectedTestErrors = [];
  const warmupFolds = 2;
  for (let fold = 0; fold < foldCount; fold += 1) {
    const origin = firstOrigin + (fold * horizonSessions);
    const actual = closes[origin + horizonSessions];
    const foldErrors = {};
    for (const model of Object.keys(allErrors)) {
      const forecast = forecastFromModel(closes, closes[origin], horizonSessions, model, origin);
      if (Number.isFinite(actual) && actual > 0 && Number.isFinite(forecast) && forecast > 0) {
        foldErrors[model] = {
          absolutePercentError: Math.abs((actual - forecast) / actual) * 100,
          logError: Math.log(actual / forecast),
        };
      }
    }
    if (!foldErrors["random-walk"] || !foldErrors["damped-drift"]) continue;

    let selectedAtOrigin = "random-walk";
    if (fold >= warmupFolds) {
      const priorRandomWalkMape = average(allErrors["random-walk"].map((item) => item.absolutePercentError));
      const priorDriftMape = average(allErrors["damped-drift"].map((item) => item.absolutePercentError));
      const priorImprovement = priorRandomWalkMape > 0
        ? ((priorRandomWalkMape - priorDriftMape) / priorRandomWalkMape) * 100
        : 0;
      if (priorImprovement >= 5) selectedAtOrigin = "damped-drift";
      testErrors["random-walk"].push(foldErrors["random-walk"]);
      testErrors["damped-drift"].push(foldErrors["damped-drift"]);
      selectedTestErrors.push({
        model: selectedAtOrigin,
        ...foldErrors[selectedAtOrigin],
      });
    }

    for (const model of Object.keys(allErrors)) {
      allErrors[model].push(foldErrors[model]);
    }
  }

  const meanAbsolutePercentError = (model) => average(
    testErrors[model].map((item) => item.absolutePercentError),
  );
  const randomWalkMape = meanAbsolutePercentError("random-walk");
  const dampedDriftMape = meanAbsolutePercentError("damped-drift");
  const selectedMape = average(selectedTestErrors.map((item) => item.absolutePercentError));
  if (!Number.isFinite(randomWalkMape) || !Number.isFinite(dampedDriftMape) || !Number.isFinite(selectedMape)) {
    return {
      available: false,
      horizonSessions,
      reason: "Historical forward-test errors could not be calculated from valid prices.",
      validationFolds: foldCount,
    };
  }

  const driftImprovementPct = randomWalkMape > 0
    ? ((randomWalkMape - dampedDriftMape) / randomWalkMape) * 100
    : 0;
  const model = driftImprovementPct >= 5 ? "damped-drift" : "random-walk";
  const selectedErrors = selectedTestErrors.map((item) => item.logError);
  const lowerError = percentile(selectedErrors, 0.1);
  const upperError = percentile(selectedErrors, 0.9);
  const pointForecast = forecastFromModel(closes, currentPrice, horizonSessions, model);
  const historicalErrorRange = {
    low: pointForecast * Math.exp(lowerError),
    high: pointForecast * Math.exp(upperError),
    lowerErrorPct: (Math.exp(lowerError) - 1) * 100,
    upperErrorPct: (Math.exp(upperError) - 1) * 100,
  };

  return {
    available: true,
    horizonSessions,
    pointForecast,
    historicalErrorRange,
    model,
    modelLabel: model === "damped-drift" ? "Damped historical drift" : "No-change baseline",
    validation: {
      folds: selectedTestErrors.length,
      totalForwardFolds: foldCount,
      warmupFolds,
      prequentialStrategyMapePct: selectedMape,
      randomWalkMapePct: randomWalkMape,
      dampedDriftMapePct: dampedDriftMape,
      driftImprovementPct,
      evaluatedSessions: selectedTestErrors.length * horizonSessions,
    },
    method: model === "damped-drift"
      ? "At each validation origin, drift is selected only if it beat the no-change baseline by at least 5% on earlier folds. Drift is half the mean of the trailing 126 daily log returns after trimming the outer 10% from each tail."
      : "The no-change baseline is used when damped drift did not beat it by at least 5% on earlier folds. The live point estimate remains the latest price.",
    rangeMethod: "Empirical 10th–90th percentile of out-of-sample log forecast errors from non-overlapping rolling-origin tests. This is a historical error range, not a probability interval or guarantee.",
  };
}

function makeFactor(label, observed, contribution, explanation) {
  return {
    label,
    observed,
    contribution,
    explanation,
    available: contribution !== null,
  };
}

function finishScore(factors, minimumEvidence = 0) {
  const available = factors.filter((factor) => factor.available);
  const rawScore = 50 + available.reduce((total, factor) => total + factor.contribution, 0);
  return {
    score: available.length >= minimumEvidence ? Math.round(clamp(rawScore, 0, 100)) : null,
    rawScore: Math.round(rawScore * 10) / 10,
    evidence: available.length,
    minimumEvidence,
    baseScore: 50,
    factors,
  };
}

function formatPercent(value) {
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function formatRupeeValue(value) {
  return `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function describePriceChange(value, reference) {
  if (!reference) return formatPercent(value);
  return `${formatPercent(value)} · ${reference.previous.date} close ${formatRupeeValue(reference.previous.close)} → ${reference.current.date} provider price ${formatRupeeValue(reference.current.close)}`;
}

function boundedContribution(value, weight, range) {
  return Math.sign(value) * weight * clamp(Math.abs(value) / range, 0, 1);
}

function growthFactor(label, series, multiplier, cap) {
  const current = series.at(-1);
  const previous = series.at(-2);
  const growth = growthPercent(current?.value, previous?.value);
  if (growth === null) {
    return {
      growth: null,
      factor: makeFactor(label, "Not enough comparable annual data", null, "Needs current and previous positive annual values."),
    };
  }
  const contribution = clamp(growth * multiplier, -cap, cap);
  return {
    growth,
    factor: makeFactor(
      label,
      `${formatPercent(growth)} · ${previous.date} ${formatRupeeValue(previous.value)} → ${current.date} ${formatRupeeValue(current.value)}`,
      contribution,
      `Annual growth × ${multiplier} point per percentage point, capped at ±${cap} points.`,
    ),
  };
}

function fundamentalFactors(fundamentals) {
  const netIncome = growthFactor("Net income growth", fundamentals.netIncome, 0.2, 15);
  const operatingIncome = growthFactor("Operating income growth", fundamentals.operatingIncome, 0.15, 12);
  const latestCashFlow = fundamentals.freeCashFlow.at(-1);
  const cashFlowFactor = latestCashFlow
    ? makeFactor(
      "Free cash flow",
      `${latestCashFlow.value >= 0 ? "Positive" : "Negative"} · ${latestCashFlow.date} · ${formatRupeeValue(latestCashFlow.value)}`,
      latestCashFlow.value >= 0 ? 10 : -10,
      "Positive reported free cash flow adds 10 points; negative reported free cash flow subtracts 10.",
    )
    : makeFactor("Free cash flow", "Not reported", null, "No annual free cash flow value was available.");

  const debt = fundamentals.totalDebt.at(-1);
  const equity = fundamentals.equity.at(-1);
  const debtToEquity = Number.isFinite(debt?.value) && Number.isFinite(equity?.value) && equity.value > 0
    ? debt.value / equity.value
    : null;
  const debtFactor = debtToEquity === null
    ? makeFactor("Debt / equity", "Not enough reported data", null, "Needs latest reported debt and positive equity.")
    : makeFactor(
      "Debt / equity",
      `${debtToEquity.toFixed(2)}× · debt ${formatRupeeValue(debt.value)} (${debt.date}) / equity ${formatRupeeValue(equity.value)} (${equity.date})`,
      debtToEquity <= 1 ? 10 : debtToEquity > 3 ? -12 : 0,
      "≤1× adds 10 points; >3× subtracts 12; between those thresholds adds 0.",
    );

  return {
    factors: [netIncome.factor, operatingIncome.factor, cashFlowFactor, debtFactor],
    netIncomeGrowth: netIncome.growth,
    operatingIncomeGrowth: operatingIncome.growth,
    debtToEquity,
    evidence: [netIncome.factor, operatingIncome.factor, cashFlowFactor, debtFactor].filter((factor) => factor.available).length,
  };
}

function scoreShortTerm(metrics) {
  const monthly = Number.isFinite(metrics.change1m)
    ? makeFactor(
      "1-month price change",
      describePriceChange(metrics.change1m, metrics.reference1m),
      boundedContribution(metrics.change1m, 20, 12),
      "Signed 1-month change × 20/12 points per percentage point, capped at ±20.",
    )
    : makeFactor("1-month price change", "Not available", null, "Needs at least 22 daily closes.");
  const quarterly = Number.isFinite(metrics.change3m)
    ? makeFactor(
      "3-month price change",
      describePriceChange(metrics.change3m, metrics.reference3m),
      boundedContribution(metrics.change3m, 25, 12),
      "Signed 3-month change × 25/12 points per percentage point, capped at ±25.",
    )
    : makeFactor("3-month price change", "Not available", null, "Needs at least 64 daily closes.");
  const average50 = Number.isFinite(metrics.distance50d)
    ? makeFactor(
      "Price vs 50-day average",
      `${formatPercent(metrics.distance50d)} · price ${formatRupeeValue(metrics.currentPrice)} vs average ${formatRupeeValue(metrics.average50)}`,
      metrics.distance50d >= 0 ? 10 : -10,
      "10 points above the 50-day average; −10 below it.",
    )
    : makeFactor("Price vs 50-day average", "Not available", null, "Needs valid daily prices.");
  const volatility = Number.isFinite(metrics.volatility)
    ? makeFactor(
      "Annualized historical volatility",
      `${metrics.volatility.toFixed(1)}% · population standard deviation of daily close returns × √252`,
      metrics.volatility > 50 ? -clamp((metrics.volatility - 50) * 0.3, 0, 15) : 0,
      "Above 50%, subtract 0.3 points per percentage point over 50%, capped at −15.",
    )
    : makeFactor("Annualized historical volatility", "Not available", null, "Needs at least 20 daily returns.");
  return finishScore([monthly, quarterly, average50, volatility]);
}

function scoreLongTerm(metrics, factors, fundamentalEvidence) {
  const trend = Number.isFinite(metrics.distance200d)
    ? makeFactor(
      "Price vs 200-day average",
      `${formatPercent(metrics.distance200d)} · price ${formatRupeeValue(metrics.currentPrice)} vs average ${formatRupeeValue(metrics.average200)}`,
      metrics.distance200d >= 0 ? 10 : -10,
      "10 points above the 200-day average; −10 below it.",
    )
    : makeFactor("Price vs 200-day average", "Not available", null, "Needs at least 200 daily closes.");
  const allFactors = [...factors, trend];
  const score = finishScore(allFactors, 2);
  const fundamentals = finishScore(factors, 2);
  return {
    ...score,
    netIncomeGrowth: growthPercent(
      metrics.fundamentals.netIncome.at(-1)?.value,
      metrics.fundamentals.netIncome.at(-2)?.value,
    ),
    operatingIncomeGrowth: growthPercent(
      metrics.fundamentals.operatingIncome.at(-1)?.value,
      metrics.fundamentals.operatingIncome.at(-2)?.value,
    ),
    debtToEquity: factors.find((factor) => factor.label === "Debt / equity")?.available
      ? fundamentalEvidence.debtToEquity
      : null,
    fundamentalScore: fundamentals.score,
    fundamentalRawScore: fundamentals.rawScore,
    fundamentalEvidence: fundamentals.evidence,
    fundamentalFactors: factors,
  };
}

function assessResilienceWatch(metrics, fundamentals) {
  const priceWeakness = [];
  if (Number.isFinite(metrics.change3m) && metrics.change3m <= -8) {
    priceWeakness.push(`3-month decline ${formatPercent(metrics.change3m)} (threshold −8%)`);
  }
  if (Number.isFinite(metrics.distance200d) && metrics.distance200d <= -10) {
    priceWeakness.push(`price ${formatPercent(metrics.distance200d)} below 200-day average (threshold −10%)`);
  }
  if (Number.isFinite(metrics.low52wProximity) && metrics.low52wProximity <= 10) {
    priceWeakness.push(`${metrics.low52wProximity.toFixed(1)}% above 52-week low (threshold ≤10%)`);
  }
  const eligible = fundamentals.fundamentalScore !== null
    && fundamentals.fundamentalScore >= 65
    && fundamentals.fundamentalEvidence >= 3
    && priceWeakness.length > 0;
  return {
    eligible,
    fundamentalScore: fundamentals.fundamentalScore,
    fundamentalEvidence: fundamentals.fundamentalEvidence,
    priceWeakness,
    criteria: "Fundamental score ≥65/100 from at least 3 reported annual indicators, plus at least one defined price-weakness trigger.",
    status: eligible
      ? "Meets a fundamentals-plus-price-weakness screen; not a recovery prediction."
      : "Does not currently meet the watchlist screen; missing data is not treated as positive evidence.",
  };
}

function confidenceFor(evidence, hasPriceHistory) {
  const coverage = evidence + (hasPriceHistory ? 1 : 0);
  if (coverage >= 5) return "Higher";
  if (coverage >= 3) return "Moderate";
  return "Limited";
}

export function analyzeStock({ company, priceData, financialData, financialError = null }) {
  const result = priceData?.chart?.result?.[0];
  if (!result) {
    return {
      company,
      available: false,
      error: priceData?.chart?.error?.description ?? "Price history is unavailable.",
    };
  }

  const quote = result.indicators?.quote?.[0];
  const history = (result.timestamp ?? []).map((timestamp, index) => ({
    date: new Date(timestamp * 1000).toISOString().slice(0, 10),
    close: quote?.close?.[index],
  })).filter((item) => Number.isFinite(item.close));
  const closes = history.map((item) => item.close);
  const currentPrice = Number.isFinite(result.meta?.regularMarketPrice)
    ? result.meta.regularMarketPrice
    : closes.at(-1);
  if (!Number.isFinite(currentPrice) || closes.length < 30) {
    return { company, available: false, error: "Not enough valid price history to screen." };
  }

  const financialSeries = financialData?.timeseries;
  const fundamentals = {
    netIncome: toAnnualSeries(financialSeries, "annualNetIncome"),
    operatingIncome: toAnnualSeries(financialSeries, "annualOperatingIncome"),
    totalDebt: toAnnualSeries(financialSeries, "annualTotalDebt"),
    equity: toAnnualSeries(financialSeries, "annualStockholdersEquity"),
    operatingCashFlow: toAnnualSeries(financialSeries, "annualOperatingCashFlow"),
    freeCashFlow: toAnnualSeries(financialSeries, "annualFreeCashFlow"),
  };
  const fundamentalsAvailable = Object.values(fundamentals).some((values) => values.length > 0);

  const closeAt = (daysBack) => closes.length > daysBack ? closes[closes.length - 1 - daysBack] : null;
  const referenceAt = (daysBack) => {
    const previous = history.length > daysBack ? history[history.length - 1 - daysBack] : null;
    if (!previous) return null;
    return {
      previous,
      current: {
        date: result.meta?.regularMarketTime
          ? new Date(result.meta.regularMarketTime * 1000).toISOString().slice(0, 10)
          : history.at(-1).date,
        close: currentPrice,
      },
    };
  };
  const average50 = average(closes.slice(-50));
  const average200 = closes.length >= 200 ? average(closes.slice(-200)) : null;
  const metrics = {
    currentPrice,
    previousClose: result.meta?.chartPreviousClose ?? closes.at(-2) ?? null,
    change1m: changePercent(currentPrice, closeAt(21)),
    reference1m: referenceAt(21),
    change3m: changePercent(currentPrice, closeAt(63)),
    reference3m: referenceAt(63),
    change6m: changePercent(currentPrice, closeAt(126)),
    change1y: changePercent(currentPrice, closeAt(252)),
    average50,
    average200,
    distance50d: changePercent(currentPrice, average50),
    distance200d: changePercent(currentPrice, average200),
    volatility: calculateVolatility(closes.slice(-253)),
    high52w: result.meta?.fiftyTwoWeekHigh ?? null,
    low52w: result.meta?.fiftyTwoWeekLow ?? null,
    low52wProximity: Number.isFinite(result.meta?.fiftyTwoWeekLow) && result.meta.fiftyTwoWeekLow > 0
      ? ((currentPrice - result.meta.fiftyTwoWeekLow) / result.meta.fiftyTwoWeekLow) * 100
      : null,
    marketTime: result.meta?.regularMarketTime
      ? new Date(result.meta.regularMarketTime * 1000).toISOString()
      : null,
    history,
    fundamentals,
  };

  const fundamentalAssessment = fundamentalFactors(fundamentals);
  const shortTerm = scoreShortTerm(metrics);
  const longTerm = scoreLongTerm(metrics, fundamentalAssessment.factors, fundamentalAssessment);
  const resilienceWatch = assessResilienceWatch(metrics, longTerm);
  const forecasts = {
    oneMonth: forecastPrice(closes, currentPrice, 21),
    threeMonths: forecastPrice(closes, currentPrice, 63),
    longTerm: {
      available: false,
      horizonLabel: "3–5 years",
      reason: "The free feed provides about two years of daily prices and limited annual fundamentals, but no validated multi-year earnings and valuation model. A numeric long-range target would be speculative.",
      scenarioOnly: true,
    },
  };
  return {
    company,
    available: true,
    metrics,
    shortTermScore: shortTerm.score,
    shortTermDetails: shortTerm,
    longTermScore: longTerm.score,
    longTermDetails: longTerm,
    fundamentalScore: longTerm.fundamentalScore,
    resilienceWatch,
    forecasts,
    fundamentalSignals: longTerm,
    fundamentalsAvailable,
    fundamentalsError: financialError,
    confidence: confidenceFor(longTerm.evidence, history.length >= 180),
    risk: Number.isFinite(metrics.volatility) && metrics.volatility >= 50
      ? "Elevated volatility"
      : longTerm.debtToEquity !== null && longTerm.debtToEquity > 3
        ? "High debt/equity"
        : "Review company risks",
    lastUpdated: new Date().toISOString(),
  };
}

export function rankStocks(stocks, horizon = "short") {
  const scoreKey = horizon === "long" ? "longTermScore" : "shortTermScore";
  return stocks
    .filter((stock) => stock.available && Number.isFinite(stock[scoreKey]))
    .sort((a, b) => b[scoreKey] - a[scoreKey]);
}
