const state = {
  stocks: [],
  horizon: "short",
  filter: "all",
  watchlistOnly: false,
  sector: "all",
  search: "",
  allLimit: 20,
  topLimit: 6,
  favourites: new Set(),
};

try {
  const saved = JSON.parse(localStorage.getItem("marketfield-watchlist") || "[]");
  if (Array.isArray(saved)) state.favourites = new Set(saved.filter((item) => typeof item === "string"));
} catch {
  state.favourites = new Set();
}

const elements = {
  topStocks: document.querySelector("#top-stocks"),
  allStocks: document.querySelector("#all-stocks"),
  companiesCount: document.querySelector("#companies-count"),
  positiveTrends: document.querySelector("#positive-trends"),
  fundamentalCoverage: document.querySelector("#fundamental-coverage"),
  lastUpdated: document.querySelector("#last-updated"),
  failedCount: document.querySelector("#failed-count"),
  snapshotNote: document.querySelector("#snapshot-note"),
  dataStatus: document.querySelector("#data-status"),
  tableSummary: document.querySelector("#table-summary"),
  allSummary: document.querySelector("#all-summary"),
  search: document.querySelector("#search-input"),
  sector: document.querySelector("#sector-select"),
  dialog: document.querySelector("#company-dialog"),
  dialogBody: document.querySelector("#dialog-body"),
  toast: document.querySelector("#toast"),
};

const formatNumber = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const formatInteger = new Intl.NumberFormat("en-IN");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function formatPrice(value) {
  return Number.isFinite(value) ? `₹${formatNumber.format(value)}` : "—";
}

function formatPercent(value, digits = 1) {
  if (!Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function formatCompact(value) {
  if (!Number.isFinite(value)) return "Not reported";
  const absolute = Math.abs(value);
  if (absolute >= 1e12) return `₹${(value / 1e12).toFixed(2)}T`;
  if (absolute >= 1e9) return `₹${(value / 1e9).toFixed(2)}B`;
  if (absolute >= 1e7) return `₹${(value / 1e7).toFixed(2)}Cr`;
  return `₹${formatInteger.format(value)}`;
}

function dateTime(value) {
  if (!value) return "Not available";
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function changeClass(value) {
  if (!Number.isFinite(value)) return "change-neutral";
  return value >= 0 ? "change-positive" : "change-negative";
}

function signalLabel(score) {
  if (!Number.isFinite(score)) return { label: "Not enough data", tone: "signal-muted" };
  if (score >= 70) return { label: "Stronger signals", tone: "signal-positive" };
  if (score >= 55) return { label: "Mixed-positive", tone: "signal-watch" };
  if (score >= 45) return { label: "Mixed", tone: "signal-muted" };
  return { label: "Weaker signals", tone: "signal-negative" };
}

function scoreMarkup(score) {
  if (!Number.isFinite(score)) return '<span class="score-dash">—</span>';
  const tone = score >= 65 ? "score-green" : score < 40 ? "score-red" : "score-amber";
  return `<span class="score-badge ${tone}">${score}<span>/100</span></span>`;
}

function contributionLabel(value) {
  if (!Number.isFinite(value)) return "Not included";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)} points`;
}

function scoreBreakdownMarkup(title, details, open = false) {
  if (!details) return "";
  const scoreText = Number.isFinite(details.score)
    ? `${details.score}/100`
    : `Not scored · ${details.evidence}/${details.minimumEvidence} required factors`;
  const capNote = `Raw ${details.rawScore.toFixed(1)} was clamped to 0–100 and rounded.`;
  return `<details class="score-breakdown" ${open ? "open" : ""}>
    <summary><span>${escapeHtml(title)}</span><strong>${scoreText}</strong></summary>
    <div class="score-breakdown-body">
      <p class="score-equation">Starting score <strong>50</strong> + factor contributions = raw score; the displayed score is clamped to <strong>0–100</strong> and rounded.</p>
      <div class="score-factor-row score-base-row"><span><strong>Starting score</strong><small>Neutral baseline; not a probability</small></span><b>+50.0 points</b></div>
      ${(details.factors ?? []).map((factor) => `<div class="score-factor-row">
        <span><strong>${escapeHtml(factor.label)}</strong><small>${escapeHtml(factor.observed)}</small><small>${escapeHtml(factor.explanation)}</small></span>
        <b class="${Number.isFinite(factor.contribution) ? changeClass(factor.contribution) : "change-neutral"}">${escapeHtml(contributionLabel(factor.contribution))}</b>
      </div>`).join("")}
      <p class="score-cap-note">${escapeHtml(capNote)} ${details.evidence} factor${details.evidence === 1 ? "" : "s"} included${details.minimumEvidence ? `; minimum required: ${details.minimumEvidence}` : ""}. This is a rule-based historical screen, not a probability or forecast.</p>
    </div>
  </details>`;
}

function priceForecastMarkup(title, forecast, currentPrice) {
  if (!forecast?.available) {
    return `<article class="forecast-card forecast-unavailable"><h4>${escapeHtml(title)}</h4><p>${escapeHtml(forecast?.reason ?? "A forecast is not available for this horizon.")}</p></article>`;
  }
  const range = forecast.historicalErrorRange;
  const validation = forecast.validation;
  const validationDescription = validation.folds < 5
    ? `Limited validation sample: ${validation.folds} scored folds from ${validation.totalForwardFolds} rolling origins`
    : `${validation.folds} scored folds from ${validation.totalForwardFolds} rolling origins`;
  return `<article class="forecast-card">
    <div class="forecast-title"><h4>${escapeHtml(title)}</h4><span class="forecast-horizon">${forecast.horizonSessions} sessions</span></div>
    <div class="forecast-estimate"><span>Model estimate · not a target</span><strong>${formatPrice(forecast.pointForecast)}</strong><small class="${changeClass((forecast.pointForecast / currentPrice - 1) * 100)}">${formatPercent((forecast.pointForecast / currentPrice - 1) * 100)} from latest price</small></div>
    <div class="forecast-range"><span>Historical error range</span><strong>${formatPrice(range.low)} – ${formatPrice(range.high)}</strong><small>Based on past forward-test errors; not a confidence interval.</small></div>
    <div class="forecast-validation"><strong>${escapeHtml(forecast.modelLabel)}</strong><span>${escapeHtml(validationDescription)} · ${validation.warmupFolds} warm-up folds</span><span>Walk-forward strategy MAPE ${validation.prequentialStrategyMapePct.toFixed(1)}% · no-change ${validation.randomWalkMapePct.toFixed(1)}% · drift ${validation.dampedDriftMapePct.toFixed(1)}%</span></div>
    <details class="forecast-method"><summary>Model and range details</summary><p>${escapeHtml(forecast.method)} ${escapeHtml(forecast.rangeMethod)}</p></details>
  </article>`;
}

function longTermScenarioMarkup(symbol, currentPrice, forecast) {
  return `<article class="scenario-card">
    <div class="forecast-title"><h4>Long term · 3–5 years</h4><span class="forecast-horizon">Scenario planner</span></div>
    <p>${escapeHtml(forecast.reason)} Enter your own annual price-return assumptions below. These are illustrative scenarios, not app-generated forecasts or expected returns.</p>
    <form class="scenario-form" data-symbol="${escapeHtml(symbol)}" data-current-price="${currentPrice}">
      <label>Bear assumption (%)<input type="number" name="bear" min="-99" max="100" step="0.5" required placeholder="e.g. -10"></label>
      <label>Base assumption (%)<input type="number" name="base" min="-99" max="100" step="0.5" required placeholder="e.g. 5"></label>
      <label>Bull assumption (%)<input type="number" name="bull" min="-99" max="100" step="0.5" required placeholder="e.g. 15"></label>
      <button type="submit" class="scenario-button">Calculate scenarios</button>
      <span class="scenario-feedback" aria-live="polite"></span>
      <div class="scenario-results" hidden></div>
    </form>
    <p class="scenario-footnote">Calculation: latest provider price × (1 + your assumed annual return)<sup>years</sup>. Assumes a constant annual return; excludes dividends, taxes, costs, dilution, and changes in valuation.</p>
  </article>`;
}

function renderTopTable() {
  const isResilience = state.horizon === "resilience";
  const scoreKey = state.horizon === "short"
    ? "shortTermScore"
    : isResilience ? "fundamentalScore" : "longTermScore";
  const heading = document.querySelector("#recommendation-title");
  const description = document.querySelector("#recommendation-description");
  const headers = document.querySelector("#top-stocks").closest("table").querySelectorAll("thead th");
  if (isResilience) {
    heading.textContent = "Fundamentals resilient, price weak";
    description.textContent = "A rule-based watchlist for further research. A price dip can also reflect deteriorating prospects; it does not imply a recovery.";
    headers[4].textContent = "FUNDAMENTAL SCORE";
    headers[5].textContent = "PRICE-WEAKNESS TRIGGER";
  } else {
    heading.textContent = "Worth a closer look";
    description.textContent = "Historical indicators for research—not a prediction, recommendation, or expected return.";
    headers[4].textContent = "RESEARCH SIGNAL";
    headers[5].textContent = "RISK CHECK";
  }
  const candidates = state.stocks.filter((stock) => (
    stock.available
    && (isResilience
      ? stock.resilienceWatch?.eligible
      : Number.isFinite(stock[scoreKey]))
  ));
  const ranked = candidates
    .sort((a, b) => b[scoreKey] - a[scoreKey])
    .slice(0, state.topLimit);

  if (!ranked.length) {
    const noAvailableQuotes = state.stocks.length > 0 && state.stocks.every((stock) => !stock.available);
    const providerError = state.stocks.find((stock) => !stock.available && stock.error)?.error;
    const emptyMessage = noAvailableQuotes
      ? `No price data is available (${providerError || "provider unavailable"}). No candidates can be scored without prices.`
      : isResilience
      ? "No companies currently meet every fundamentals-plus-price-weakness rule. This can change as new prices and annual filings arrive."
      : "No companies currently have enough data for this score.";
    elements.topStocks.innerHTML = `<tr><td colspan="7" class="loading-cell">${state.stocks.length ? emptyMessage : "No screen data is loaded yet."}</td></tr>`;
    elements.tableSummary.textContent = noAvailableQuotes
      ? `Provider unavailable · ${providerError || "price data not available"}`
      : state.stocks.length
      ? isResilience ? "Zero current matches · missing data is not positive evidence" : "Waiting for sufficient provider data"
      : "Waiting for data";
    document.querySelector("#show-more").hidden = true;
    return;
  }

  elements.topStocks.innerHTML = ranked.map((stock, index) => {
    const metrics = stock.metrics;
    const score = stock[scoreKey];
    const signal = signalLabel(score);
    const riskClass = isResilience
      ? "risk-elevated"
      : stock.risk === "Elevated volatility" || stock.risk === "High debt/equity" ? "risk-elevated" : "risk-review";
    const reason = isResilience
      ? stock.resilienceWatch.priceWeakness[0]
      : stock.risk;
    const signalDescription = isResilience
      ? "Annual fundamental screen"
      : signal.label;
    return `<tr class="stock-row" data-symbol="${escapeHtml(stock.company.symbol)}">
      <td><div class="company-cell"><span class="rank-number">${String(index + 1).padStart(2, "0")}</span><div class="company-avatar">${escapeHtml(stock.company.symbol.slice(0, 2))}</div><div class="company-name-wrap"><strong>${escapeHtml(stock.company.name)}</strong><span>${escapeHtml(stock.company.symbol)} · ${escapeHtml(stock.company.industry)}</span></div></div></td>
      <td class="price-cell">${formatPrice(metrics.currentPrice)}</td>
      <td><span class="change-cell ${changeClass(metrics.change1m)}">${formatPercent(metrics.change1m)}</span></td>
      <td><span class="change-cell ${changeClass(metrics.change3m)}">${formatPercent(metrics.change3m)}</span></td>
      <td><div class="signal-cell">${scoreMarkup(score)}<span class="signal-label ${isResilience ? "signal-watch" : signal.tone}">${signalDescription}</span></div></td>
      <td><span class="risk-tag ${riskClass}" title="${escapeHtml(isResilience ? stock.resilienceWatch.priceWeakness.join("; ") : stock.risk)}">${escapeHtml(reason)}</span></td>
      <td><button class="row-arrow" data-open="${escapeHtml(stock.company.symbol)}" aria-label="View ${escapeHtml(stock.company.name)} details">↗</button></td>
    </tr>`;
  }).join("");

  const scoreName = state.horizon === "short" ? "short-term" : "long-term";
  elements.tableSummary.textContent = isResilience
    ? `Showing ${ranked.length} of ${candidates.length} candidates · score uses annual fundamentals only; news is not scored`
    : `Ranked by ${scoreName} signals · 1–3 months or 3–5 years, respectively`;
  document.querySelector("#show-more").hidden = ranked.length >= candidates.length;
}

function filteredStocks() {
  return state.stocks.filter((stock) => {
    const query = state.search.toLowerCase();
    const matchesSearch = !query
      || stock.company.name.toLowerCase().includes(query)
      || stock.company.symbol.toLowerCase().includes(query)
      || stock.company.industry.toLowerCase().includes(query);
    const matchesSector = state.sector === "all" || stock.company.industry === state.sector;
    if (!matchesSearch || !matchesSector) return false;
    if (!stock.available) return !state.watchlistOnly && state.filter === "all";

    const matchesFilter = state.watchlistOnly
      ? state.favourites.has(stock.company.symbol)
        : state.filter === "all"
          || (state.filter === "positive" && stock.metrics.change3m > 0)
          || (state.filter === "higher-confidence" && stock.confidence === "Higher")
          || (state.filter === "resilience" && stock.resilienceWatch?.eligible);
    return matchesFilter;
  });
}

function renderAllTable() {
  const stocks = filteredStocks();
  const visible = stocks.slice(0, state.allLimit);

  elements.allStocks.innerHTML = visible.length
    ? visible.map((stock) => {
      if (!stock.available) {
        return `<tr class="unavailable-stock-row">
          <td><div class="company-cell"><div class="company-avatar">${escapeHtml(stock.company.symbol.slice(0, 2))}</div><div class="company-name-wrap"><strong>${escapeHtml(stock.company.name)}</strong><span>${escapeHtml(stock.company.symbol)}</span></div></div></td>
          <td><span class="sector-tag">${escapeHtml(stock.company.industry)}</span></td>
          <td colspan="5" class="unavailable-stock-data">Price data unavailable</td>
          <td></td>
        </tr>`;
      }
      return `<tr class="stock-row" data-symbol="${escapeHtml(stock.company.symbol)}">
        <td><div class="company-cell"><div class="company-avatar">${escapeHtml(stock.company.symbol.slice(0, 2))}</div><div class="company-name-wrap"><strong>${escapeHtml(stock.company.name)}</strong><span>${escapeHtml(stock.company.symbol)}</span></div></div></td>
        <td><span class="sector-tag">${escapeHtml(stock.company.industry)}</span></td>
        <td class="price-cell">${formatPrice(stock.metrics.currentPrice)}</td>
        <td><span class="change-cell ${changeClass(stock.metrics.change1m)}">${formatPercent(stock.metrics.change1m)}</span></td>
        <td><span class="change-cell ${changeClass(stock.metrics.change3m)}">${formatPercent(stock.metrics.change3m)}</span></td>
        <td>${scoreMarkup(stock.shortTermScore)}</td>
        <td>${scoreMarkup(stock.longTermScore)}</td>
        <td><button class="row-arrow" data-open="${escapeHtml(stock.company.symbol)}" aria-label="View ${escapeHtml(stock.company.name)} details">↗</button></td>
      </tr>`;
    }).join("")
    : '<tr><td colspan="8" class="loading-cell">No companies match these filters.</td></tr>';

  const availableCount = stocks.filter((stock) => stock.available).length;
  elements.allSummary.textContent = `Showing ${visible.length} of ${stocks.length} constituents · ${availableCount} with price data`;
  document.querySelector("#all-show-more").hidden = visible.length >= stocks.length;
}

function updateWatchlist() {
  document.querySelector("#watchlist-count").textContent = String(state.favourites.size);
  try {
    localStorage.setItem("marketfield-watchlist", JSON.stringify([...state.favourites]));
  } catch {
    showToast("Watchlist could not be saved in this browser.");
  }
}

function renderOverview(data) {
  const available = state.stocks.filter((stock) => stock.available);
  const providerError = state.stocks.find((stock) => !stock.available && stock.error)?.error;
  const positive = available.filter((stock) => stock.metrics.change3m > 0).length;
  const withFundamentals = available.filter((stock) => stock.fundamentalsAvailable).length;
  elements.companiesCount.textContent = String(data.universe.count);
  elements.positiveTrends.textContent = available.length ? `${Math.round((positive / available.length) * 100)}%` : "—";
  elements.fundamentalCoverage.textContent = available.length ? `${Math.round((withFundamentals / available.length) * 100)}%` : "—";
  elements.lastUpdated.textContent = dateTime(data.lastUpdated);
  elements.failedCount.textContent = data.universe.failedCount
    ? `${data.universe.failedCount} quotes unavailable${!available.length && providerError ? ` · ${providerError}` : ""}`
    : `${data.universe.availableCount} quotes available`;
  elements.dataStatus.textContent = !available.length && providerError
    ? `Provider unavailable · ${providerError}`
    : data.universe.fundamentalsFailedCount
    ? `${data.universe.availableCount}/${data.universe.count} prices · ${data.universe.fundamentalsFailedCount} financial feed errors`
    : `${data.universe.availableCount}/${data.universe.count} prices · indicative`;
  elements.snapshotNote.textContent = `${data.universe.name} · screen refreshed ${dateTime(data.lastUpdated)}`;
  document.querySelector("#today-date").textContent = new Intl.DateTimeFormat("en-IN", {
    weekday: "short", day: "numeric", month: "short",
  }).format(new Date());
  document.querySelector("#market-status").textContent = "Indicative data · may be delayed";

  const sectors = [...new Set(available.map((stock) => stock.company.industry))].sort();
  elements.sector.innerHTML = '<option value="all">All sectors</option>' + sectors.map((sector) => (
    `<option value="${escapeHtml(sector)}">${escapeHtml(sector)}</option>`
  )).join("");
}

function historyChart(history) {
  if (!Array.isArray(history) || history.length < 2) return '<div class="empty-chart">Price history not available</div>';
  const points = history.slice(-120);
  const values = points.map((point) => point.close);
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const span = maximum - minimum || 1;
  const path = values.map((value, index) => {
    const x = (index / (values.length - 1)) * 600;
    const y = 110 - ((value - minimum) / span) * 96;
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const positive = values.at(-1) >= values[0];
  return `<svg class="price-chart" viewBox="0 0 600 120" role="img" aria-label="Recent historical closing prices">
    <defs><linearGradient id="chart-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="${positive ? "#44a684" : "#dc7777"}" stop-opacity=".2"/><stop offset="100%" stop-color="${positive ? "#44a684" : "#dc7777"}" stop-opacity="0"/></linearGradient></defs>
    <path d="${path} L600,120 L0,120 Z" fill="url(#chart-fill)"></path>
    <path d="${path}" fill="none" stroke="${positive ? "#368e70" : "#cb6666"}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></path>
  </svg>`;
}

function annualMetricRows(title, values) {
  const latest = values?.at(-1);
  const prior = values?.at(-2);
  return `<div class="fundamental-metric"><span>${escapeHtml(title)}</span><strong>${latest ? formatCompact(latest.value) : "Not reported"}</strong><small>${latest ? escapeHtml(latest.date) : "Provider data unavailable"}${prior ? ` · prior ${formatCompact(prior.value)}` : ""}</small></div>`;
}

function fundamentalGrowthLabel(label, value) {
  const tone = Number.isFinite(value) ? (value >= 0 ? "change-positive" : "change-negative") : "change-neutral";
  return `<div class="detail-stat"><span>${escapeHtml(label)}</span><strong class="${tone}">${formatPercent(value)}</strong></div>`;
}

async function openCompany(symbol) {
  const stock = state.stocks.find((item) => item.company.symbol === symbol);
  if (!stock) return;

  document.querySelector("#dialog-avatar").textContent = symbol.slice(0, 2);
  document.querySelector("#dialog-name").textContent = stock.company.name;
  document.querySelector("#dialog-symbol").textContent = `${symbol} · ${stock.company.industry}`;
  const shortSignal = signalLabel(stock.shortTermScore);
  const longSignal = signalLabel(stock.longTermScore);
  const m = stock.metrics;
  const f = stock.metrics.fundamentals;
  const fundamentalDetails = {
    score: stock.fundamentalScore,
    rawScore: stock.longTermDetails.fundamentalRawScore,
    evidence: stock.longTermDetails.fundamentalEvidence,
    minimumEvidence: 2,
    factors: stock.longTermDetails.fundamentalFactors,
  };
  const yahooSymbol = `${symbol}.NS`;
  const yahooProfile = `https://finance.yahoo.com/quote/${encodeURIComponent(yahooSymbol)}/`;
  const newsSearch = `https://news.google.com/search?q=${encodeURIComponent(`${stock.company.name} NSE India`)}&hl=en-IN&gl=IN&ceid=IN:en`;
  elements.dialogBody.innerHTML = `
    <div class="detail-price-row"><div><span class="detail-label">LATEST AVAILABLE PRICE</span><strong class="detail-price">${formatPrice(m.currentPrice)}</strong><span class="detail-updated">Price timestamp: ${dateTime(m.marketTime)}</span></div><button class="watch-button ${state.favourites.has(symbol) ? "watching" : ""}" data-watch="${escapeHtml(symbol)}">${state.favourites.has(symbol) ? "♥ Watching" : "♡ Watch"}</button></div>
    <div class="detail-chart">${historyChart(m.history)}<div class="chart-caption"><span>Historical daily closes · approximately 2 years</span><span>Not a forecast</span></div></div>
    <div class="detail-section forecast-section"><div class="detail-section-heading"><div><span class="eyebrow">MODEL + BACKTEST</span><h3>Short-term price outlook</h3></div><span class="confidence-tag">21 &amp; 63 sessions</span></div>
      <p class="detail-explanation">These estimates are selected per stock and horizon using rolling, out-of-sample tests. The historical error range summarizes past test errors; it is not a probability or a promise. Past test performance may not persist.</p>
      <div class="forecast-grid">${priceForecastMarkup("About 1 month", stock.forecasts?.oneMonth, m.currentPrice)}${priceForecastMarkup("About 3 months", stock.forecasts?.threeMonths, m.currentPrice)}</div>
    </div>
    <div class="detail-section">${longTermScenarioMarkup(symbol, m.currentPrice, stock.forecasts?.longTerm)}</div>
    <div class="detail-grid">
      <div class="detail-stat"><span>Short-term score · 1–3 mo</span><strong>${scoreMarkup(stock.shortTermScore)} <small class="${shortSignal.tone}">${shortSignal.label}</small></strong></div>
      <div class="detail-stat"><span>Long-term score · 3–5 yr</span><strong>${scoreMarkup(stock.longTermScore)} <small class="${longSignal.tone}">${longSignal.label}</small></strong></div>
      <div class="detail-stat"><span>1-month change</span><strong class="${changeClass(m.change1m)}">${formatPercent(m.change1m)}</strong></div>
      <div class="detail-stat"><span>3-month change</span><strong class="${changeClass(m.change3m)}">${formatPercent(m.change3m)}</strong></div>
      <div class="detail-stat"><span>6-month change</span><strong class="${changeClass(m.change6m)}">${formatPercent(m.change6m)}</strong></div>
      <div class="detail-stat"><span>1-year change</span><strong class="${changeClass(m.change1y)}">${formatPercent(m.change1y)}</strong></div>
      <div class="detail-stat"><span>52-week range</span><strong>${formatPrice(m.low52w)} – ${formatPrice(m.high52w)}</strong></div>
      <div class="detail-stat"><span>Annualized historical volatility</span><strong>${formatPercent(m.volatility)}</strong></div>
    </div>
    <div class="detail-section score-detail-section"><div class="detail-section-heading"><div><span class="eyebrow">SHOW YOUR WORK</span><h3>Why these scores?</h3></div><span class="confidence-tag">${stock.longTermDetails.evidence}/${stock.longTermDetails.factors.length} longer-term factors available</span></div>
      <p class="detail-explanation">Each point below comes from the displayed historical price or provider-reported annual figures. Expand a score to see the observed value, its exact point contribution, formula, and any missing input. The starting 50 is a neutral baseline, not a 50% chance of success. The fundamental score uses four simple, non-sector-adjusted indicators—not a complete quality or valuation assessment; debt and cash-flow ratios may not be comparable for banks, insurers, and other financial companies.</p>
      ${scoreBreakdownMarkup("Short-term score · 1–3 months", stock.shortTermDetails, state.horizon === "short")}
      ${scoreBreakdownMarkup("Longer-term score · annual fundamentals + 200-day price trend", stock.longTermDetails, state.horizon === "long")}
      ${scoreBreakdownMarkup("Fundamental-only score · excludes share-price trend", fundamentalDetails, state.horizon === "resilience")}
    </div>
    <div class="detail-section resilience-explanation"><div class="detail-section-heading"><div><span class="eyebrow">PRICE WEAKNESS + FUNDAMENTALS</span><h3>${stock.resilienceWatch.eligible ? "On the fundamentals + dip research watchlist" : "Fundamentals + dip watchlist check"}</h3></div><span class="confidence-tag">${stock.resilienceWatch.fundamentalEvidence}/4 annual factors</span></div>
      <p class="detail-explanation">${escapeHtml(stock.resilienceWatch.status)} Rule: ${escapeHtml(stock.resilienceWatch.criteria)}</p>
      ${stock.resilienceWatch.priceWeakness.length
        ? `<ul class="watch-reasons">${stock.resilienceWatch.priceWeakness.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>`
        : '<p class="detail-explanation">No defined price-weakness trigger was found at this data refresh.</p>'}
      <p class="detail-explanation"><strong>This screen does not determine whether a decline is temporary, whether the stock is undervalued, or whether the business will recover. News is shown separately and is not scored; negative headlines may indicate material risks and must be investigated.</strong></p>
    </div>
    <div class="detail-section"><div class="detail-section-heading"><div><span class="eyebrow">FUNDAMENTALS SNAPSHOT</span><h3>Reported annual financials</h3></div><span class="confidence-tag">${escapeHtml(stock.confidence)} confidence</span></div>
      <p class="detail-explanation">Reported figures are in INR and reflect Yahoo Finance's public annual financial-timeseries data; annual dates are shown for each item. Price factors use Yahoo Finance's NSE daily-chart data and the displayed provider timestamp. These public feeds are not official exchange filings or guaranteed real-time quotes. Missing data is left blank; this is not a complete financial statement or valuation.${stock.fundamentalsError ? ` The provider request failed: ${escapeHtml(stock.fundamentalsError)}` : ""}</p>
      <div class="provider-links"><span>Check source context:</span><a href="${escapeHtml(yahooProfile)}" target="_blank" rel="noopener noreferrer">Yahoo Finance profile ↗</a><a href="${escapeHtml(newsSearch)}" target="_blank" rel="noopener noreferrer">Google News search ↗</a></div>
      <div class="fundamental-grid">
        ${annualMetricRows("Net income", f.netIncome)}
        ${annualMetricRows("Operating income", f.operatingIncome)}
        ${annualMetricRows("Operating cash flow", f.operatingCashFlow)}
        ${annualMetricRows("Free cash flow", f.freeCashFlow)}
        ${annualMetricRows("Total debt", f.totalDebt)}
        ${annualMetricRows("Shareholders' equity", f.equity)}
      </div>
      <div class="detail-grid detail-growth-grid">
        ${fundamentalGrowthLabel("Net income growth, latest annual comparison", stock.fundamentalSignals.netIncomeGrowth)}
        ${fundamentalGrowthLabel("Operating income growth, latest annual comparison", stock.fundamentalSignals.operatingIncomeGrowth)}
        <div class="detail-stat"><span>Debt / equity, latest reported</span><strong>${Number.isFinite(stock.fundamentalSignals.debtToEquity) ? `${stock.fundamentalSignals.debtToEquity.toFixed(2)}×` : "Not reported"}</strong></div>
      </div>
    </div>
    <div class="detail-section"><div class="detail-section-heading"><div><span class="eyebrow">WHAT'S HAPPENING</span><h3>Recent company news</h3></div><span class="confidence-tag">Google News RSS</span></div><div class="news-list" id="company-news"><span class="loading-news"><span class="loader small"></span>Loading headlines…</span></div></div>
    <div class="detail-risk"><strong>Risk check · ${escapeHtml(stock.risk)}</strong><p>Scores are based only on the historical price and annual metrics shown here. They omit valuation, management, industry, event, and personal suitability analysis. Verify company filings and current prices independently.</p></div>`;

  if (!elements.dialog.open) elements.dialog.showModal();
  loadNews(symbol);
}

async function loadNews(symbol) {
  const newsContainer = document.querySelector("#company-news");
  if (!newsContainer) return;
  try {
    const response = await fetch(`/api/news?symbol=${encodeURIComponent(symbol)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "News could not be loaded.");
    if (!data.items.length) {
      newsContainer.innerHTML = '<span class="empty-news">No matching headlines found. This is not a signal that the company has no news.</span>';
      return;
    }
    newsContainer.innerHTML = data.items.map((item) => `<a class="news-item" href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer">
      <span class="news-title">${escapeHtml(item.title)}</span><span class="news-meta">${escapeHtml(item.source || "Google News")} · ${escapeHtml(item.publishedAt)}</span><span class="news-arrow">↗</span>
    </a>`).join("");
  } catch (error) {
    newsContainer.innerHTML = `<span class="empty-news">${escapeHtml(error.message)}</span>`;
  }
}

let toastTimer;
function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2800);
}

async function loadScreen(refresh = false) {
  const refreshButton = document.querySelector("#refresh-button");
  refreshButton.classList.add("is-refreshing");
  elements.dataStatus.textContent = refresh ? "Refreshing public data…" : "Loading public data…";
  elements.topStocks.innerHTML = '<tr><td colspan="7" class="loading-cell"><span class="loader"></span>Fetching prices and annual financial history. The first load may take a little while.</td></tr>';
  try {
    const response = await fetch(`/api/screen${refresh ? "?refresh=1" : ""}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Market data could not be loaded.");
    state.stocks = data.stocks;
    renderOverview(data);
    renderTopTable();
    renderAllTable();
    document.querySelector(".market-strip").title = data.marketDataNotice;
  } catch (error) {
    elements.dataStatus.textContent = "Data unavailable";
    elements.snapshotNote.textContent = error.message;
    elements.topStocks.innerHTML = `<tr><td colspan="7" class="error-cell">${escapeHtml(error.message)}<br><button class="text-button retry-button" id="retry-button">Try again</button></td></tr>`;
    document.querySelector("#retry-button")?.addEventListener("click", () => loadScreen(true));
    showToast("Market data could not be loaded. Check your connection and try again.");
  } finally {
    refreshButton.classList.remove("is-refreshing");
  }
}

document.querySelector("#refresh-button").addEventListener("click", () => loadScreen(true));
document.querySelector("#explore-button").addEventListener("click", () => document.querySelector("#screen").scrollIntoView({ behavior: "smooth" }));
document.querySelector("#view-all-button").addEventListener("click", () => document.querySelector(".screener-section").scrollIntoView({ behavior: "smooth" }));
document.querySelector("#show-more").addEventListener("click", () => {
  state.topLimit = state.stocks.length;
  renderTopTable();
});
document.querySelector("#all-show-more").addEventListener("click", () => {
  state.allLimit += 20;
  renderAllTable();
});
document.querySelector("#close-dialog").addEventListener("click", () => elements.dialog.close());
elements.dialog.addEventListener("click", (event) => {
  if (event.target === elements.dialog) elements.dialog.close();
});
document.querySelectorAll(".horizon-button").forEach((button) => {
  button.addEventListener("click", () => {
    state.horizon = button.dataset.horizon;
    state.topLimit = 6;
    document.querySelectorAll(".horizon-button").forEach((item) => item.classList.toggle("selected", item === button));
    renderTopTable();
  });
});
document.querySelectorAll(".filter-chip").forEach((button) => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    state.watchlistOnly = false;
    state.allLimit = 20;
    document.querySelectorAll(".filter-chip").forEach((item) => item.classList.toggle("active", item === button));
    renderAllTable();
  });
});
elements.search.addEventListener("input", () => {
  state.search = elements.search.value.trim();
  state.watchlistOnly = false;
  state.allLimit = 20;
  renderAllTable();
});
elements.sector.addEventListener("change", () => {
  state.sector = elements.sector.value;
  state.watchlistOnly = false;
  state.allLimit = 20;
  renderAllTable();
});
document.addEventListener("click", (event) => {
  const openButton = event.target.closest("[data-open]");
  const companyRow = event.target.closest("tr.stock-row[data-symbol]");
  const watchButton = event.target.closest("[data-watch]");
  if (openButton) openCompany(openButton.dataset.open);
  else if (companyRow && !event.target.closest("a, button, input, select")) openCompany(companyRow.dataset.symbol);
  if (watchButton) {
    const symbol = watchButton.dataset.watch;
    if (state.favourites.has(symbol)) state.favourites.delete(symbol);
    else state.favourites.add(symbol);
    updateWatchlist();
    watchButton.classList.toggle("watching", state.favourites.has(symbol));
    watchButton.textContent = state.favourites.has(symbol) ? "♥ Watching" : "♡ Watch";
  }
});
document.addEventListener("submit", (event) => {
  const form = event.target.closest(".scenario-form");
  if (!form) return;
  event.preventDefault();

  const feedback = form.querySelector(".scenario-feedback");
  const output = form.querySelector(".scenario-results");
  const currentPrice = Number(form.dataset.currentPrice);
  const values = ["bear", "base", "bull"].map((name) => Number(new FormData(form).get(name)));
  if (!Number.isFinite(currentPrice) || currentPrice <= 0 || values.some((value) => !Number.isFinite(value))) {
    feedback.textContent = "Enter a valid annual-return assumption for each scenario.";
    output.hidden = true;
    return;
  }
  if (values[0] > values[1] || values[1] > values[2]) {
    feedback.textContent = "Order the annual returns from lowest (bear) to highest (bull).";
    output.hidden = true;
    return;
  }

  const scenarios = ["Bear", "Base", "Bull"];
  output.innerHTML = `<table class="scenario-table"><thead><tr><th>SCENARIO</th><th>ANNUAL ASSUMPTION</th><th>3 YEARS</th><th>5 YEARS</th></tr></thead><tbody>${values.map((annualReturn, index) => {
    const projectedPrice = (years) => currentPrice * ((1 + annualReturn / 100) ** years);
    return `<tr><td>${scenarios[index]}</td><td>${formatPercent(annualReturn)}</td><td>${formatPrice(projectedPrice(3))}</td><td>${formatPrice(projectedPrice(5))}</td></tr>`;
  }).join("")}</tbody></table><p>Illustration from your assumptions; not a model forecast or investment recommendation.</p>`;
  output.hidden = false;
  feedback.textContent = "Scenario prices calculated from your assumptions.";
});
document.querySelector(".nav-item[href='#watchlist']").addEventListener("click", (event) => {
  event.preventDefault();
  state.filter = "all";
  state.watchlistOnly = true;
  state.search = "";
  elements.search.value = "";
  state.sector = "all";
  elements.sector.value = "all";
  state.allLimit = 20;
  document.querySelectorAll(".filter-chip").forEach((button) => button.classList.toggle("active", false));
  renderAllTable();
  document.querySelector(".screener-section").scrollIntoView({ behavior: "smooth" });
});
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    elements.search.focus();
    document.querySelector(".screener-section").scrollIntoView({ behavior: "smooth" });
  }
});

updateWatchlist();
loadScreen();
setInterval(() => {
  if (!document.hidden) loadScreen();
}, 5 * 60 * 1000);
