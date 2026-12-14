# Marketfield — NSE stock research

A no-cost, locally run research dashboard for the **NIFTY LargeMidcap 250**. It combines public index constituents with historical prices, selected annual financial metrics, company news, and short-horizon price-model estimates with rolling historical validation. Scores and estimates are research tools, not buy/sell recommendations, guaranteed predictions, or personalized financial advice.

## Run it

Requirements: Node.js 20 or newer and an internet connection. No account, API key, paid data plan, database, or npm package installation is required.

1. Open a terminal in this folder.
2. Run `npm start` (or `node server.mjs`).
3. Open `http://127.0.0.1:4173` in your browser.
4. Use **Refresh** to request a new screen. The first load can take a few minutes because the app requests price and financial histories for the constituents. An open tab checks for updated data every five minutes; the server reuses its 15-minute in-memory cache until it expires.
5. Press `Ctrl+K` to focus the company search. Company details include a watchlist button; the watchlist is saved in this browser only.

The server listens on all network interfaces so a hosting platform such as Render can reach it. It has no authentication or request rate limiting; do not expose it publicly until you have considered the risks of unrestricted access and repeated data refreshes. For a Render Web Service, connect the repository, use `npm start` as the start command, and let Render provide the `PORT` environment variable. Free instances sleep when idle, so the first request after a pause may take longer and trigger a fresh data load.

## What each part does

- `server.mjs` — HTTP server; fetches and validates the index list, requests prices for up to two companies at once, caches the latest screen in memory for 15 minutes, serves company news, and returns static website files.
- `src/data-fetch.mjs` — Yahoo Finance JSON requests, with one bounded retry for HTTP 429 responses.
- `src/analysis.mjs` — calculates historical price changes, moving averages, annualized volatility, fundamental changes, debt/equity, point-by-point score breakdowns, rolling-origin short-horizon forecasts, and the separate fundamentals-plus-price-weakness research watchlist.
- `public/index.html` — accessible page structure, navigation, market summary, company tables, and company-detail dialog.
- `public/styles.css` — responsive visual design for desktop and smaller screens.
- `public/app.js` — browser behavior: data loading, horizon and watchlist selection, search, sector filters, exact score explanations, forecast validation display, user-assumption long-term scenarios, company details, news links, and local watchlist.
- `test/analysis.test.mjs` — focused tests for score calculations, forecast model selection and validation, insufficient-history behavior, the fundamentals-plus-price-weakness watchlist, and ranking.
- `test/data-fetch.test.mjs` — tests for rate-limit retries and provider error handling.

## Data sources and important limitations

- **Universe:** the official Nifty Indices CSV `https://niftyindices.com/IndexConstituent/ind_niftylargemidcap250list.csv`. This index is the app's documented definition of “NSE top 250”: the NIFTY LargeMidcap 250 constituents. The constituents are refreshed from the index file at most once per 24 hours while the server is running.
- **Prices:** Yahoo Finance's public chart endpoint, for NSE-listed symbols (`.NS`), with daily candles. This is not an exchange-authorized real-time feed. Prices may be delayed, stale, unavailable, adjusted, or rate-limited. Requests are limited to two companies at once, and HTTP 429 responses are retried once while respecting short `Retry-After` values. A hosted provider may still rate-limit or block the service; confirm quotes with your broker or official exchange before acting.
- **Listing scope:** the selected index constituents are quoted using their NSE listings. BSE quotes are not fetched separately in this version.
- **Fundamentals:** Yahoo Finance's public fundamentals-timeseries endpoint, using annual operating income, net income, total debt, shareholders' equity, operating cash flow, and free cash flow when reported. This is a partial snapshot, not a full set of audited statements. Missing metrics are displayed as unavailable rather than inferred.
- **News:** Google News RSS search results for a company name and NSE; headlines link to the original publisher. Coverage, freshness, relevance, and sentiment are not guaranteed. Headlines do not affect the scores.
- **Costs:** the application itself has no paid dependency or API key. Public providers can change access, impose limits, or have separate terms for use and redistribution; review their current terms. A free public endpoint does not guarantee production-grade uptime, licensing, or live exchange data.

The top strip calls the information **indicative** rather than promising a refresh interval equal to exchange latency. During the NSE regular session, normally 9:15 a.m.–3:30 p.m. India time on trading days, the app still cannot guarantee real-time delivery. Outside market hours, the latest available provider price can be an earlier close.

## How to read the scores

- **Every displayed score starts at 50.** The app adds the exact contribution from each available factor, clamps the raw total to 0–100, and rounds to a whole number. A score of 100 means this simple formula reached or exceeded its ceiling. It does **not** mean 100% confidence, a 100% chance of profit, or a recommendation. Company details show the observed input, contribution, formula, and missing inputs behind each score.
- **Short-term (1–3 months):** `50 + 1-month contribution + 3-month contribution + 50-day trend contribution + volatility contribution`. One-month return contributes `sign(return) × 20 × min(|return| / 12%, 1)`. Three-month return contributes `sign(return) × 25 × min(|return| / 12%, 1)`. Price above/below its 50-day simple average adds/subtracts 10. Annualized daily-return volatility above 50% subtracts `min((volatility − 50) × 0.3, 15)`. The score is a short-horizon historical momentum screen; it has no valuation or financial-quality adjustment.
- **Longer-term research score (3–5 year label):** `50 + net-income growth contribution + operating-income growth contribution + free-cash-flow contribution + debt/equity contribution + 200-day trend contribution`. Latest-vs-prior positive annual net-income growth contributes `growth × 0.2` points (capped at ±15); operating-income growth contributes `growth × 0.15` (capped at ±12). Positive/negative latest reported free cash flow adds/subtracts 10. Debt/equity at or below 1 adds 10; above 3 subtracts 12; between these thresholds adds 0. Price above/below its 200-day simple average adds/subtracts 10. At least two factors must be available. The “3–5 year” wording describes a research horizon, **not** what the one-year annual comparisons or 200-day trend can predict; this score is not a validated 3–5 year forecast.
- **Fundamental-only score:** uses the same 50-point starting value and only the four reported financial factors above; it deliberately excludes share-price trend. At least two factors are needed to calculate it.
- **Fundamentals + dip research watchlist:** a stock is included only when its fundamental-only score is at least 65, at least three of the four annual financial factors are available, and at least one price-weakness condition is met: a 3-month decline of 8% or more; price at least 10% below the 200-day average; or price within 10% above its provider-reported 52-week low. The watchlist displays the actual matching condition. The thresholds are transparent screening choices, **not** evidence that the stock is cheap, the setback is temporary, or the price will recover.
- **Not sector-adjusted:** the fundamental indicators and debt/cash-flow thresholds are generic. Capital structure and cash-flow measures are not directly comparable across industries (particularly banks, insurers, and other financial companies), and the score is not a full business-quality or valuation analysis.
- **News is not an input to any score or watchlist condition.** The app presents headlines as unverified context, not a sentiment verdict. A negative headline may describe a real and lasting business risk. Users should inspect the linked source and company filings rather than assume that “good fundamentals” outweigh bad news.
- **Confidence:** indicates coverage of the available historical and fundamental inputs, not the probability of a gain or the reliability of an investment thesis.
- **Risk checks:** flag elevated historical volatility or a high reported debt/equity ratio. “Review company risks” means that this small set of checks is not a complete risk assessment.

Scores are deliberately descriptive and do not produce price targets, entry dates, expected returns, or a recommendation to buy. Index membership is not an endorsement of a security. Historical patterns and reported figures can change and do not predict future results.

## Price forecasts and scenarios

- **Short-term forecast horizons:** 21 and 63 trading sessions (roughly one and three months). Each stock/horizon compares a no-change baseline with a damped historical-drift model.
- **Walk-forward model choice:** evaluates up to 12 non-overlapping forecast folds using only prices that were available at each fold's origin. Each fold requires at least 126 preceding daily prices to estimate drift. The first two folds are warm-up; for every later fold, the model is chosen using only errors from earlier folds. Damped drift is used only when it previously beat the no-change baseline's mean absolute percentage error (MAPE) by at least 5%. At least five total folds (two warm-up plus three scored folds) are required. The current model is selected from the accumulated post-warm-up comparisons. This reduces, but does not remove, overfitting and regime-change risk.
- **Damped drift:** computes daily log returns over the trailing 126 sessions at each origin, trims the outer 10% at both tails, halves the remaining mean, then compounds it for the forecast horizon. Damping and the conservative baseline comparison limit trend extrapolation. This is still a small experimental model, not an investment-grade forecasting system.
- **Forecast range:** the displayed low/high values apply the 10th/90th percentiles of the prequential strategy's scored out-of-sample log errors to the latest provider price. The range is an empirical summary of those past tests—not a calibrated confidence interval, probability, maximum loss, or guarantee. Walk-forward strategy MAPE, no-change/drift benchmark MAPE, scored/total fold counts, and warm-up count are shown alongside each estimate so the user can judge historical validation. When fewer than five scored folds are available, the UI flags the sample as limited.
- **Long term (3–5 years): no app-generated target.** About two years of prices and one comparable annual earnings growth period do not support a validated 3–5-year point forecast. The app instead provides a scenario calculator: the user enters bear/base/bull annual price-return assumptions and sees `current price × (1 + assumed return)^years` for years 3 and 5. These are user assumptions—not predictions—and exclude dividends, taxes, costs, dilution, and changes in valuation.
- **Validation limitations:** rolling tests on the available recent price feed do not prove future accuracy. They can be affected by survivorship, corporate actions, missing or adjusted data, market regime changes, provider errors, and the small number of test folds. The scenario calculator is not backtested. Reliable multi-year modeling would require longer point-in-time prices, audited multi-year financials, sector-appropriate valuation inputs, and out-of-sample testing.

## Tests

Run `npm test` for the focused analysis and forecast tests. Run `node --check server.mjs`, `node --check src/analysis.mjs`, and `node --check public/app.js` for syntax checks.

## Future improvements

1. **Licensed market data:** replace unofficial public endpoints with an exchange-authorized or broker-provided feed, with explicit latency, redistribution, and licensing guarantees.
2. **Validated fundamentals:** add a documented primary-source pipeline for quarterly and annual filings, corporate actions, restatements, valuation ratios, and comparable historical periods; show source links and filing dates.
3. **News quality:** use a licensed provider, deduplicate headlines, separate company filings from general news, and evaluate sentiment with citations and a human-review path. Do not silently let an LLM make investment decisions.
4. **Backtesting and calibration:** expand the current rolling-origin tests to point-in-time constituents, corporate actions, transaction costs, and longer out-of-sample windows. Only add an automated multi-year price target after validating a sector-appropriate earnings/valuation model.
5. **Reliability and scale:** add persistent caching, a background job queue, retries with rate limits, per-provider health/freshness indicators, monitoring, and user-visible partial failures.
6. **Security and deployment:** add authentication, HTTPS, a privacy and data-retention policy, secure configuration, and a proper hosting setup before exposing the service publicly.
7. **User features:** add saved portfolios, configurable alerts, exports, sector comparisons, and accessibility/browser tests.

Do not treat a free data feed or an attractive dashboard as a substitute for professional, legal, tax, or investment advice.
