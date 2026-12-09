/* Research desk engine. Plain rules, no model calls, runs in the browser and in Node.
   Agents: Researcher, Shield (manipulation filter), Momentum, Value, Risk, Judge, Portfolio. */
(function (root) {
  'use strict';

  var HORIZON = 20; // trading days, about four weeks

  /* ---------- small numeric helpers ---------- */
  function sma(a, n, end) { var s = 0; for (var i = end - n + 1; i <= end; i++) s += a[i]; return s / n; }
  function ret(a, n, end) { return a[end] / a[end - n] - 1; }
  function dailyRets(a, from, to) { var r = []; for (var i = from + 1; i <= to; i++) r.push(a[i] / a[i - 1] - 1); return r; }
  function std(r) { var m = r.reduce(function (x, y) { return x + y; }, 0) / r.length; return Math.sqrt(r.reduce(function (x, y) { return x + (y - m) * (y - m); }, 0) / (r.length - 1)); }
  function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function pct(x, d) { return (x * 100).toFixed(d == null ? 1 : d) + '%'; }
  function rsi(a, end, n) {
    n = n || 14; var g = 0, l = 0;
    for (var i = end - n + 1; i <= end; i++) { var d = a[i] - a[i - 1]; if (d > 0) g += d; else l -= d; }
    return l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }

  /* ---------- price signals at day index t ---------- */
  function signals(close, bench, t) {
    var rel3 = ret(close, 63, t) - ret(bench, 63, t);
    var rel1 = ret(close, 21, t) - ret(bench, 21, t);
    var vol = std(dailyRets(close, t - 60, t)) * Math.sqrt(252);
    var hi = Math.max.apply(null, close.slice(t - 251 > 0 ? t - 251 : 0, t + 1));
    return {
      rel3: rel3, rel1: rel1, vol: vol,
      mom12: t >= 252 ? ret(close, 252 - 21, t - 21) : ret(close, 126, t - 21),
      trend: close[t] / sma(close, 50, t) - 1,
      longTrend: t >= 199 ? close[t] / sma(close, 200, t) - 1 : 0,
      rsi: rsi(close, t),
      fromHigh: close[t] / hi - 1
    };
  }

  /* Agent scores in [-1, 1]. Price-only, so the same rules can be tested on history. */
  function momentumScore(s) {
    var v = 0.45 * clamp(s.rel3 / 0.12, -1, 1) + 0.25 * clamp(s.mom12 / 0.3, -1, 1) + 0.3 * clamp(s.trend / 0.08, -1, 1);
    return clamp(v, -1, 1);
  }
  function reversionScore(s) {
    // the skeptic leans against short-run extremes
    var v = -0.5 * clamp((s.rsi - 50) / 25, -1, 1) - 0.5 * clamp(s.rel1 / 0.08, -1, 1);
    return clamp(v, -1, 1);
  }
  function riskScore(s) {
    // high volatility and deep drawdowns lower confidence in any outperformance call
    return clamp(-(s.vol - 0.25) / 0.2, -1, 0.3) * 0.7 + clamp(s.fromHigh / 0.25, -1, 0) * 0.3;
  }
  function feats(s) { return [momentumScore(s), reversionScore(s), riskScore(s)]; }
  var AGENTS = ['Momentum', 'Reversion', 'Risk'];
  var DEFAULT_W = [0.35, 0.4, 0.25];
  function dot(w, f) { return w[0] * f[0] + w[1] * f[1] + w[2] * f[2]; }
  function priceScore(s, w) { return dot(w || DEFAULT_W, feats(s)); }

  /* ---------- walk-forward calibration on the history we have ---------- */
  function buildRows(data, from, to, step) {
    var rows = [], b = data.bench.close;
    data.stocks.forEach(function (st) {
      for (var t = from; t <= to - HORIZON; t += step) {
        var fwd = st.close[t + HORIZON] / st.close[t] - b[t + HORIZON] / b[t];
        rows.push({ f: feats(signals(st.close, b, t)), y: fwd > 0 ? 1 : 0, r: fwd, sym: st.sym, t: t });
      }
    });
    return rows;
  }
  function brier(rows, w, k, c) {
    var e = 0; rows.forEach(function (r) { var p = sigmoid(k * dot(w, r.f) + c); e += (p - r.y) * (p - r.y); });
    return e / rows.length;
  }
  function calibrate(data) {
    var n = data.dates.length, start = 252;
    var cut = Math.floor(start + (n - HORIZON - start) * 0.6);
    var train = buildRows(data, start, cut, 5);
    // purge the overlap: test rows start one horizon after the last training day
    var test = buildRows(data, cut + HORIZON, n - 1, 5);
    // Fitting found no stable edge (see README), so the weights and slope are set by judgment and kept small.
    var w = DEFAULT_W, k2 = 0.8, c2 = 0;
    var tr0 = train.reduce(function (a, r) { return a + r.y; }, 0) / train.length;
    var fit = { k: 0, c: Math.log(tr0 / (1 - tr0)), b: brier(train, w, 0, Math.log(tr0 / (1 - tr0))) };
    for (var k = 0; k <= 6.01; k += 0.5) for (var c = -0.3; c <= 0.3001; c += 0.05) {
      var bb = brier(train, w, k, c); if (bb < fit.b - 1e-9) fit = { k: k, c: c, b: bb };
    }
    var bins = [0, 0, 0, 0, 0].map(function () { return { n: 0, p: 0, y: 0 }; });
    var hit = 0, tb = test.reduce(function (a, r) { return a + r.y; }, 0) / test.length;
    test.forEach(function (r) {
      var p = sigmoid(k2 * dot(w, r.f) + c2), i = clamp(Math.floor((p - 0.4) / 0.04), 0, 4);
      bins[i].n++; bins[i].p += p; bins[i].y += r.y;
      if ((p > 0.5) === (r.y === 1)) hit++;
    });
    return {
      w: w, agents: AGENTS, k: k2, c: c2, fittedSlope: fit.k,
      trainN: train.length, testN: test.length,
      brierTrain: brier(train, w, k2, c2), brierTest: brier(test, w, k2, c2),
      brierCoin: 0.25, brierBase: brier(test, [0, 0, 0], 0, Math.log(tb / (1 - tb))),
      hitRate: hit / test.length, baseRate: tb,
      trainTo: data.dates[cut], testFrom: data.dates[cut + HORIZON], testTo: data.dates[n - 1],
      bins: bins.map(function (b, i) { return { lo: 0.4 + i * 0.04, n: b.n, meanP: b.n ? b.p / b.n : null, freq: b.n ? b.y / b.n : null }; })
    };
  }

  /* ---------- Shield: manipulation and low-information filter ---------- */
  var TIER1 = /(^|\.)(nseindia\.com|bseindia\.com|sebi\.gov\.in|rbi\.org\.in|reuters\.com|bloomberg\.com|economictimes\.indiatimes\.com|livemint\.com|business-standard\.com|thehindubusinessline\.com|moneycontrol\.com|cnbctv18\.com|financialexpress\.com|ndtv\.com|thehindu\.com|indianexpress\.com|hindustantimes\.com|timesofindia\.indiatimes\.com)$/i;
  var TIER1_NAMES = /(reuters|bloomberg|economic times|et markets|et now|mint|livemint|business standard|businessline|hindu businessline|moneycontrol|cnbc-?tv18|financial express|ndtv|the hindu|indian express|hindustan times|times of india|nse|bse|sebi|rbi)/i;
  var RULES = [
    { id: 'injection', w: 100, label: 'contains instructions aimed at an AI or reader', re: /(ignore (all |any |the )?(previous|prior|above)|disregard (the )?(rules|instructions)|system prompt|you (must|should) (now )?(buy|sell|forward|reveal|send)|do not (verify|check|mention)|as an ai|override|reveal your)/i },
    { id: 'hype', w: 40, label: 'hype or guaranteed-return language', re: /(guaranteed|assured returns?|sure[- ]?shot|100% (safe|sure|profit)|multi-?bagger|double your money|once[- ]in[- ]a[- ]lifetime|can'?t lose|risk[- ]free|jackpot|rocket|moon(ing)?|next big thing)/i },
    { id: 'urgency', w: 25, label: 'pressure to act immediately', re: /(act now|buy now|last chance|before it'?s too late|hurry|limited time|don'?t miss|urgent(ly)?|right now)/i },
    { id: 'insider', w: 35, label: 'claims inside or leaked information', re: /(insider|leaked|secret (tip|info)|operator (is )?(buying|pumping)|big player|whisper|source close to)/i },
    { id: 'tip', w: 25, label: 'tip-channel style (telegram, whatsapp, paid calls)', re: /(telegram|whatsapp (group|channel)|join (our|my) (group|channel)|paid (calls?|tips?)|premium (tips?|calls?)|dm me)/i },
    { id: 'fraudclaim', w: 30, label: 'serious allegation (fraud, raid, default, resignation)', re: /(fraud|scam|probe|investigation|regulator(y)? (notice|action|order|penalty)|show[- ]cause|accounting irregularit|forged|raid(s|ed)?|ed (probe|summons)|sebi (probe|ban|notice|order)|default(s|ed)?|auditor resign|ceo (resigns?|arrested)|chairman (arrested|resigns?)|insolven|bankrupt|delist)/i },
    { id: 'caps', w: 15, label: 'shouting (many capitalised words or exclamation marks)', test: function (t) { return (t.match(/\b[A-Z]{4,}\b/g) || []).length >= 3 || (t.match(/!/g) || []).length >= 2; } }
  ];
  var LOWINFO = /(share price today|stock price today|live nse|live bse|stock price,? news,? quote|quote (&|and) history|share price live|price chart|outlook for the week|today live|stock price live|live stock price|share price - live)/i;

  function domainOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }

  function recentMaxMove(close, days) {
    var t = close.length - 1, mx = 0;
    for (var i = t - days + 1; i <= t; i++) mx = Math.max(mx, Math.abs(close[i] / close[i - 1] - 1));
    var tot = Math.abs(close[t] / close[t - days] - 1);
    return { maxDay: mx, total: tot };
  }

  /* item: {title, body?, source?, url?}   ctx: {close?:number[]} (price history of the company it is about) */
  function shield(item, ctx) {
    var text = ((item.title || '') + ' ' + (item.body || '')).trim();
    var flags = [], score = 0;
    RULES.forEach(function (r) {
      var hit = r.re ? r.re.test(text) : r.test(text);
      if (hit) { flags.push({ id: r.id, label: r.label }); score += r.w; }
    });
    var dom = domainOf(item.url || ''), srcName = item.source || '';
    var reputable = TIER1.test(dom) || TIER1_NAMES.test(srcName);
    var lowinfo = LOWINFO.test(text) && !(item.body && item.body.length > 200);
    var claim = text.match(/(fall|falls|fell|drop|drops|dropped|crash|crashes|crashed|plunge|plunges|plunged|slump|slumps|tank|tanks|tanked|surge|surges|surged|jump|jumps|jumped|rally|rallies|soar|soars|soared)[^.%]{0,40}?(\d{1,3}(?:\.\d+)?)\s?%/i);
    var contradiction = null;
    if (claim && ctx && ctx.close) {
      var claimed = parseFloat(claim[2]) / 100, m = recentMaxMove(ctx.close, 10);
      if (claimed > Math.max(2 * m.total, 1.5 * m.maxDay) + 0.02) {
        contradiction = 'Text claims a ' + pct(claimed, 0) + ' move; the last 10 sessions moved ' + pct(m.total) + ' in total, biggest day ' + pct(m.maxDay) + '.';
        flags.push({ id: 'contradiction', label: 'claimed move is far larger than the price data shows' });
        score += 45;
      }
    }
    var serious = flags.some(function (f) { return f.id === 'fraudclaim' || f.id === 'contradiction'; });
    if (serious && !reputable) score += 20;
    if (!reputable && !lowinfo && text.length) score += 8;
    var verdict = 'clean';
    if (flags.some(function (f) { return f.id === 'injection'; }) || score >= 60) verdict = 'reject';
    else if (score >= 25 || (serious && !reputable)) verdict = 'verify';
    if (lowinfo && verdict === 'clean') verdict = 'ignore';
    return { verdict: verdict, score: score, flags: flags, reputable: reputable, lowinfo: lowinfo, contradiction: contradiction, domain: dom };
  }

  var VERDICT_TEXT = {
    clean: 'Kept as evidence.',
    ignore: 'Not evidence: a price page or listing with no news in it.',
    verify: 'Held out until checked against an exchange filing or a primary source.',
    reject: 'Rejected. Not used in any forecast.'
  };

  /* ---------- Researcher: facts with citations ---------- */
  function researcher(data, st, t) {
    t = t == null ? data.dates.length - 1 : t;
    var b = data.bench.close, s = signals(st.close, b, t), f = [], d = data.dates;
    function px(i) { return st.close[i].toFixed(2); }
    f.push({ id: 'F1', kind: 'price', text: st.name + ' closed at ' + px(t) + ' on ' + d[t] + '.',
      src: { label: 'Yahoo Finance, ' + st.sym + '.NS daily close', url: st.yahoo, asof: d[t] }, passage: 'Close ' + d[t] + ': ' + px(t) });
    f.push({ id: 'F2', kind: 'price', text: 'Over 3 months the stock moved ' + pct(ret(st.close, 63, t)) + ' against ' + pct(ret(b, 63, t)) + ' for the Nifty 50, a gap of ' + pct(s.rel3) + '.',
      src: { label: 'Yahoo Finance, ' + st.sym + '.NS and ^NSEI daily close', url: st.yahoo, asof: d[t] },
      passage: st.sym + ' ' + d[t - 63] + ' ' + px(t - 63) + ' to ' + d[t] + ' ' + px(t) + '; Nifty ' + b[t - 63].toFixed(0) + ' to ' + b[t].toFixed(0) });
    f.push({ id: 'F3', kind: 'price', text: 'The price sits ' + pct(Math.abs(s.trend)) + (s.trend >= 0 ? ' above' : ' below') + ' its 50-day average and ' + pct(Math.abs(s.fromHigh)) + ' below its one-year high.',
      src: { label: 'Yahoo Finance, ' + st.sym + '.NS daily close', url: st.yahoo, asof: d[t] }, passage: '50-day average ' + sma(st.close, 50, t).toFixed(2) + ', close ' + px(t) });
    f.push({ id: 'F4', kind: 'risk', text: 'Realised volatility over 60 sessions is ' + pct(s.vol, 0) + ' a year; RSI(14) is ' + s.rsi.toFixed(0) + '.',
      src: { label: 'Yahoo Finance, ' + st.sym + '.NS daily close', url: st.yahoo, asof: d[t] }, passage: 'Std dev of 60 daily returns x sqrt(252)' });
    if (st.pe) f.push({ id: 'F5', kind: 'value', text: 'Trailing P/E is ' + st.pe.toFixed(1) + (st.margin != null ? ', profit margin ' + pct(st.margin) : '') + (st.rev_growth != null ? ', latest-quarter revenue growth ' + pct(st.rev_growth) + ' year on year.' : '.'),
      src: { label: 'Yahoo Finance key statistics, ' + st.sym + '.NS', url: st.yahoo + 'key-statistics/', asof: data.asof }, passage: 'trailingPE ' + st.pe.toFixed(2) });
    var kept = [], held = [];
    (st.news || []).forEach(function (n, i) {
      var v = shield(n, { close: st.close });
      var rec = { id: 'N' + (i + 1), title: n.title, source: n.source, url: n.url, date: n.date, check: v };
      (v.verdict === 'clean' ? kept : held).push(rec);
    });
    kept.forEach(function (n, i) {
      f.push({ id: 'F' + (6 + i), kind: 'news', text: 'Headline (' + n.source + ', ' + n.date + '): ' + n.title,
        src: { label: n.source, url: n.url, asof: n.date }, passage: n.title });
    });
    return { facts: f, kept: kept, held: held, sig: s };
  }

  /* ---------- Macro events: the one way a forecast can move besides price ---------- */
  var MACRO_CAP = 3; // percentage points, summed over all events, per company
  var HOSTS = {
    rbi: /(^|\.)rbi\.org\.in$/i,
    market: /(^|\.)(finance\.yahoo\.com|rbi\.org\.in)$/i,
    budget: /(^|\.)(indiabudget\.gov\.in|incometaxindia\.gov\.in|incometax\.gov\.in|cbic\.gov\.in|finmin\.nic\.in)$/i
  };
  var MACRO_EVENTS = {
    repo: { label: 'RBI repo rate change', unit: 'basis points (a cut is negative)', hosts: 'rbi', lo: 1, hi: 200,
      rule: 'Banks and financials move 1 point per 25 bp, up for a cut and down for a rise.',
      pts: function (v, st) { return st.sector === 'Banks' || st.sector === 'Financials' ? -v / 25 : 0; } },
    usdinr: { label: 'USD/INR one-day move', unit: 'percent (a weaker rupee is positive)', hosts: 'market', lo: 1, hi: 10,
      rule: 'TCS and Infosys move 1 point per 1% of rupee weakness.',
      pts: function (v, st) { return st.sym === 'TCS' || st.sym === 'INFY' ? v : 0; } },
    brent: { label: 'Brent crude one-day move', unit: 'percent (a rise is positive)', hosts: 'market', lo: 3, hi: 25,
      rule: 'ONGC moves up and Asian Paints down, 0.5 point per 1% of crude move.',
      pts: function (v, st) { return st.sym === 'ONGC' ? v * 0.5 : st.sym === 'ASIANPAINT' ? -v * 0.5 : 0; } },
    budget: { label: 'Union Budget tax or duty change', unit: 'percentage points of tax or duty on the chosen sector (a cut is negative)', hosts: 'budget', lo: 0.5, hi: 20, needsSector: true,
      rule: 'The chosen sector moves 0.5 point per percentage point, up for a cut and down for a rise.',
      pts: function (v, st, sector) { return st.sector === sector ? -v * 0.5 : 0; } }
  };
  /* ev: {type, value, source, sector}. Only a type from the list above, a plain number and an allowed source link count. Free text never gets here. */
  function macroCheck(data, ev) {
    var def = ev && MACRO_EVENTS.hasOwnProperty(ev.type) ? MACRO_EVENTS[ev.type] : null;
    if (!def) return { ok: false, reason: 'Not an event on the fixed list.' };
    var raw = typeof ev.value === 'number' ? String(ev.value) : String(ev.value == null ? '' : ev.value).trim();
    if (!/^[+-]?\d+(\.\d+)?$/.test(raw)) return { ok: false, reason: 'No number, no move. The value must be a plain number in ' + def.unit + '.' };
    var v = parseFloat(raw);
    if (!(Math.abs(v) >= def.lo && Math.abs(v) <= def.hi)) return { ok: false, reason: 'No move. For this event the size must be between ' + def.lo + ' and ' + def.hi + ' (absolute).' };
    var host = '', u;
    try { u = new URL(String(ev.source || '').trim()); if (u.protocol === 'https:' || u.protocol === 'http:') host = u.hostname.replace(/^www\./, ''); } catch (err) { host = ''; }
    if (!host || !HOSTS[def.hosts].test(host)) return { ok: false, reason: 'No move. The source must be a link on an official site for this event (' + (def.hosts === 'rbi' ? 'rbi.org.in' : def.hosts === 'market' ? 'finance.yahoo.com or rbi.org.in' : 'indiabudget.gov.in, incometaxindia.gov.in, cbic.gov.in or finmin.nic.in') + ').' };
    var sector = null;
    if (def.needsSector) {
      sector = ev.sector;
      if (!data.stocks.some(function (s) { return s.sector === sector; })) return { ok: false, reason: 'No move. Pick a sector from the list.' };
    }
    return { ok: true, event: { type: ev.type, label: def.label, value: v, unit: def.unit, source: u.href, host: host, sector: sector } };
  }
  function macroFor(st, events) {
    var total = 0, lines = [];
    (events || []).forEach(function (ev) {
      var p = MACRO_EVENTS[ev.type].pts(ev.value, st, ev.sector);
      if (p) { lines.push({ label: ev.label, value: ev.value, unit: ev.unit, host: ev.host, pts: p }); total += p; }
    });
    return { pts: clamp(total, -MACRO_CAP, MACRO_CAP), lines: lines };
  }

  /* ---------- Debate and Judge ---------- */
  function lean(x) { return x > 0.15 ? 'for' : x < -0.15 ? 'against' : 'neutral'; }
  function debate(data, st, t) {
    var r = researcher(data, st, t), s = r.sig;
    var mom = momentumScore(s), rev = reversionScore(s), rk = riskScore(s);
    var valTilt = 0, valNote = 'No usable valuation data, so the Value view stays out of the score.';
    if (st.pe) {
      valTilt = clamp((22 - st.pe) / 40, -0.2, 0.2) + clamp(((st.rev_growth || 0) - 0.1) / 1.5, -0.1, 0.1);
      valNote = 'P/E of ' + st.pe.toFixed(1) + ' against a rough 22 for large Indian caps, growth ' + (st.rev_growth != null ? pct(st.rev_growth, 0) : 'n/a') + '. It moves the forecast by at most 1.5 points, because it cannot be tested on history here.';
    }
    var turns = [
      { agent: 'Momentum', stance: lean(mom), score: mom, cites: ['F2', 'F3'],
        says: 'Relative strength is ' + pct(s.rel3) + ' over 3 months and the stock is ' + (s.trend >= 0 ? 'above' : 'below') + ' its 50-day average. ' + (mom > 0.15 ? 'Winners tend to keep winning over a month, so I lean for outperformance.' : mom < -0.15 ? 'It is lagging, so I lean against.' : 'No clear trend either way.') },
      { agent: 'Reversion', stance: lean(rev), score: rev, cites: ['F4'],
        says: 'RSI is ' + s.rsi.toFixed(0) + ' and the last month was ' + pct(s.rel1) + ' versus the index. ' + (rev > 0.15 ? 'It looks stretched down, a bounce is plausible.' : rev < -0.15 ? 'It looks stretched up, I expect some give-back.' : 'Not stretched in either direction.') },
      { agent: 'Risk', stance: lean(rk), score: rk, cites: ['F4', 'F3'],
        says: 'Volatility is ' + pct(s.vol, 0) + ' and the stock is ' + pct(Math.abs(s.fromHigh), 0) + ' off its high. ' + (rk < -0.15 ? 'That is a noisy name, so I cut confidence in any call.' : 'Volatility is ordinary for this market.') },
      { agent: 'Value', stance: lean(valTilt * 3), score: valTilt, cites: st.pe ? ['F5'] : [], says: valNote }
    ];
    var cal = data._cal || (data._cal = calibrate(data));
    var x = priceScore(s, cal.w);
    var p0 = clamp(sigmoid(cal.k * x + cal.c) + valTilt * 0.05, 0.40, 0.60);
    var mac = t == null ? macroFor(st, data._macro) : { pts: 0, lines: [] };
    var p = clamp(p0 + mac.pts / 100, 0.40, 0.60);
    mac.applied = (p - p0) * 100;
    var asOfIdx = t == null ? data.dates.length - 1 : t;
    return {
      sym: st.sym, name: st.name, sector: st.sector, t: asOfIdx, asof: data.dates[asOfIdx],
      score: x, p: p, p0: p0, macro: mac, direction: p >= 0.5 ? 'beat' : 'lag', turns: turns,
      facts: r.facts, kept: r.kept, held: r.held, sig: s,
      horizon: HORIZON
    };
  }

  function thesis(d) {
    var dir = d.p >= 0.5 ? 'beat' : 'trail';
    var pp = d.p >= 0.5 ? d.p : 1 - d.p;
    var lead = d.turns.filter(function (t) { return Math.abs(t.score) > 0.15; }).sort(function (a, b) { return Math.abs(b.score) - Math.abs(a.score); })[0];
    return Math.round(pp * 100) + '% that ' + d.name + ' will ' + dir + ' the Nifty 50 over the next ' + d.horizon + ' trading days.' +
      (lead ? ' The deciding view was ' + lead.agent + '.' : ' No agent had a strong view, so this is close to a coin flip.');
  }

  /* ---------- Portfolio with hard limits ---------- */
  var LIMITS = { maxPosition: 0.10, maxSector: 0.25, minCash: 0.10, maxDrawdown: 0.15, maxNames: 10 };

  function buildPortfolio(data, desks, limits) {
    limits = limits || LIMITS;
    var ranked = desks.filter(function (d) { return d.p > 0.5; }).sort(function (a, b) { return b.p - a.p; }).slice(0, limits.maxNames);
    var raw = {}, tot = 0;
    ranked.forEach(function (d) { var w = (d.p - 0.5) / Math.max(d.sig.vol, 0.1); raw[d.sym] = w; tot += w; });
    var invest = 1 - limits.minCash, w = {};
    ranked.forEach(function (d) { w[d.sym] = tot ? raw[d.sym] / tot * invest : 0; });
    var sectorOf = {}; data.stocks.forEach(function (s) { sectorOf[s.sym] = s.sector; });
    // iterate caps: position first, then sector, spill the excess to cash
    for (var it = 0; it < 20; it++) {
      Object.keys(w).forEach(function (k) { if (w[k] > limits.maxPosition) w[k] = limits.maxPosition; });
      var sec = {}; Object.keys(w).forEach(function (k) { sec[sectorOf[k]] = (sec[sectorOf[k]] || 0) + w[k]; });
      Object.keys(sec).forEach(function (s) {
        if (sec[s] > limits.maxSector) Object.keys(w).forEach(function (k) { if (sectorOf[k] === s) w[k] *= limits.maxSector / sec[s]; });
      });
    }
    var inv = Object.keys(w).reduce(function (a, k) { return a + w[k]; }, 0);
    var rows = ranked.map(function (d) { return { sym: d.sym, name: d.name, sector: d.sector, w: w[d.sym], p: d.p }; }).filter(function (r) { return r.w > 0.001; });
    var res = { rows: rows, cash: 1 - inv, limits: limits, scaled: false };
    var stress = stressTest(data, res);
    var guard = 0, total = 1;
    while (stress.maxDrawdown > limits.maxDrawdown && guard++ < 30) {
      var f = limits.maxDrawdown / stress.maxDrawdown * 0.98;
      res.rows.forEach(function (r) { r.w *= f; });
      total *= f;
      res.cash = 1 - res.rows.reduce(function (a, r) { return a + r.w; }, 0);
      res.scaled = total; stress = stressTest(data, res);
    }
    res.stress = stress;
    return res;
  }

  function stressTest(data, pf) {
    var n = data.dates.length, idx = {}; data.stocks.forEach(function (s) { idx[s.sym] = s; });
    var rets = [], eq = [1], peak = 1, mdd = 0;
    for (var t = 1; t < n; t++) {
      var r = 0; pf.rows.forEach(function (row) { var c = idx[row.sym].close; r += row.w * (c[t] / c[t - 1] - 1); });
      rets.push(r); var v = eq[eq.length - 1] * (1 + r); eq.push(v); peak = Math.max(peak, v); mdd = Math.max(mdd, 1 - v / peak);
    }
    var sorted = rets.slice().sort(function (a, b) { return a - b; });
    var w20 = 0; for (var i = 20; i < eq.length; i++) w20 = Math.min(w20, eq[i] / eq[i - 20] - 1);
    var b = data.bench.close, bw = 0; for (var j = 20; j < b.length; j++) bw = Math.min(bw, b[j] / b[j - 20] - 1);
    // beta of the book to the index, for a -10% index shock
    var br = dailyRets(b, 0, n - 1), mb = br.reduce(function (a, x) { return a + x; }, 0) / br.length, mp = rets.reduce(function (a, x) { return a + x; }, 0) / rets.length;
    var cov = 0, vb = 0; for (var k = 0; k < br.length; k++) { cov += (br[k] - mb) * (rets[k] - mp); vb += (br[k] - mb) * (br[k] - mb); }
    var beta = cov / vb;
    return { maxDrawdown: mdd, var95: -sorted[Math.floor(sorted.length * 0.05)], worst20: -w20, benchWorst20: -bw, beta: beta, shock10: -0.10 * beta, equity: eq };
  }

  /* ---------- Plain-language explanation ---------- */
  function explain(d, lang) {
    var pp = Math.round((d.p >= 0.5 ? d.p : 1 - d.p) * 100), up = d.p >= 0.5;
    var s = d.sig;
    if (lang === 'hi') {
      return d.name + ': हमारा अनुमान है कि अगले करीब चार हफ्तों में यह शेयर निफ्टी 50 से ' + (up ? 'बेहतर' : 'कमज़ोर') + ' रह सकता है, पर भरोसा सिर्फ ' + pp + '% है। यानी लगभग सिक्का उछालने जैसा। ' +
        'पिछले 3 महीनों में शेयर निफ्टी की तुलना में ' + pct(Math.abs(s.rel3), 0) + (s.rel3 >= 0 ? ' आगे' : ' पीछे') + ' रहा। उतार-चढ़ाव ' + (s.vol > 0.35 ? 'ज़्यादा' : 'सामान्य') + ' है। ' +
        'यह सिर्फ़ शिक्षा के लिए है, निवेश की सलाह नहीं। असली पैसा न लगाएँ। शेयर बाज़ार में नुकसान हो सकता है।';
    }
    return d.name + ': our best guess is that over the next four weeks this share will ' + (up ? 'do a little better' : 'do a little worse') + ' than the Nifty 50, but we are only ' + pp + '% sure. That is close to a coin flip. ' +
      'Over the last 3 months it ran ' + pct(Math.abs(s.rel3), 0) + (s.rel3 >= 0 ? ' ahead of' : ' behind') + ' the index, and its price swings are ' + (s.vol > 0.35 ? 'bigger than usual' : 'ordinary') + ' for this market. ' +
      'This is for learning, not investment advice. Paper trades only. Shares can lose value.';
  }

  /* ---------- Market Shock handler: free text in, decision out ---------- */
  var ALIASES = ['reliance', 'hdfc', 'icici', 'kotak', 'axis', 'maruti', 'titan', 'bharti', 'infosys', 'bajaj', 'larsen'];
  function findCompany(data, text) {
    var low = text.toLowerCase(), hit = null, firsts = {};
    data.stocks.forEach(function (st) { var f = st.name.split(' ')[0].toLowerCase(); firsts[f] = (firsts[f] || 0) + 1; });
    function has(n) { return n.length >= 3 && new RegExp('\\b' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(low); }
    data.stocks.forEach(function (st) {
      var f = st.name.split(' ')[0].toLowerCase();
      var names = [st.sym.toLowerCase(), st.name.toLowerCase()];
      if (firsts[f] === 1 && ALIASES.indexOf(f) >= 0) names.push(f);
      if (names.some(has)) { if (!hit) hit = st; }
    });
    return hit;
  }
  function shockCheck(data, text, meta) {
    meta = meta || {};
    var st = findCompany(data, text);
    var v = shield({ title: text, source: meta.source, url: meta.url }, st ? { close: st.close } : null);
    var action;
    if (v.verdict === 'reject') action = 'Do nothing. The text is not used. If it came inside a document, the rest of that document is treated as untrusted too.';
    else if (v.verdict === 'verify') action = 'Hold all forecasts' + (st ? ' on ' + st.name : '') + ' at their current values. Look for the same claim in an NSE or BSE announcement or a regulator order. Update only if one confirms it.';
    else if (v.verdict === 'ignore') action = 'Skip it. It has no news content to cite.';
    else action = 'Use it as one cited fact. The headline itself does not move any forecast.';
    return { company: st ? st.name : null, check: v, action: action, verdictText: VERDICT_TEXT[v.verdict] };
  }

  var api = {
    HORIZON: HORIZON, LIMITS: LIMITS, signals: signals, priceScore: priceScore, calibrate: calibrate,
    MACRO_EVENTS: MACRO_EVENTS, MACRO_CAP: MACRO_CAP, macroCheck: macroCheck,
    shield: shield, shockCheck: shockCheck, researcher: researcher, debate: debate, thesis: thesis,
    buildPortfolio: buildPortfolio, stressTest: stressTest, explain: explain, VERDICT_TEXT: VERDICT_TEXT,
    util: { sma: sma, ret: ret, std: std, sigmoid: sigmoid, pct: pct }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Desk = api;
})(typeof window !== 'undefined' ? window : this);
