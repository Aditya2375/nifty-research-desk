"""Pull live NSE data and write data.js for the site.

Sources (all free, no API key):
  - Prices, volumes, trailing fundamentals: yfinance (Yahoo Finance)
  - Headlines: Google News RSS, one query per company
Run:  pip install yfinance pandas  &&  python fetch_data.py
"""
import json, re, sys, time, datetime as dt
import urllib.parse, urllib.request
import xml.etree.ElementTree as ET
import yfinance as yf

UNIVERSE = [
    ("RELIANCE", "Reliance Industries", "Energy"),
    ("TCS", "Tata Consultancy Services", "IT"),
    ("HDFCBANK", "HDFC Bank", "Banks"),
    ("INFY", "Infosys", "IT"),
    ("ICICIBANK", "ICICI Bank", "Banks"),
    ("HINDUNILVR", "Hindustan Unilever", "FMCG"),
    ("ITC", "ITC", "FMCG"),
    ("SBIN", "State Bank of India", "Banks"),
    ("BHARTIARTL", "Bharti Airtel", "Telecom"),
    ("LT", "Larsen & Toubro", "Capital goods"),
    ("KOTAKBANK", "Kotak Mahindra Bank", "Banks"),
    ("AXISBANK", "Axis Bank", "Banks"),
    ("MARUTI", "Maruti Suzuki", "Auto"),
    ("SUNPHARMA", "Sun Pharma", "Pharma"),
    ("TATASTEEL", "Tata Steel", "Metals"),
    ("NTPC", "NTPC", "Power"),
    ("ASIANPAINT", "Asian Paints", "Consumer"),
    ("BAJFINANCE", "Bajaj Finance", "Financials"),
    ("TITAN", "Titan Company", "Consumer"),
    ("ONGC", "Oil and Natural Gas Corp", "Energy"),
]
BENCH = "^NSEI"


def headlines(name, n=8):
    q = urllib.parse.quote(f'"{name}" share OR stock when:14d')
    url = f"https://news.google.com/rss/search?q={q}&hl=en-IN&gl=IN&ceid=IN:en"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        root = ET.fromstring(urllib.request.urlopen(req, timeout=20).read())
    except Exception as e:
        print("news fail", name, e, file=sys.stderr)
        return []
    out = []
    for it in root.iter("item"):
        title = it.findtext("title") or ""
        src = it.find("source")
        source = src.text if src is not None else ""
        title = re.sub(r"\s+-\s+" + re.escape(source) + r"$", "", title) if source else title
        out.append({
            "title": title.strip(),
            "source": source,
            "url": it.findtext("link"),
            "date": dt.datetime.strptime(it.findtext("pubDate"), "%a, %d %b %Y %H:%M:%S %Z").strftime("%Y-%m-%d"),
        })
        if len(out) >= n:
            break
    return out




def main():
    syms = [s + ".NS" for s, _, _ in UNIVERSE] + [BENCH]
    px = yf.download(syms, period="2y", interval="1d", auto_adjust=True, progress=False, group_by="ticker")
    idx = px[BENCH]["Close"].dropna().index
    dates = [d.strftime("%Y-%m-%d") for d in idx]
    stocks = []
    for sym, name, sector in UNIVERSE:
        df = px[sym + ".NS"].reindex(idx).ffill()
        tk = yf.Ticker(sym + ".NS")
        try:
            info = tk.info
        except Exception:
            info = {}
        stocks.append({
            "sym": sym, "name": name, "sector": sector,
            "yahoo": f"https://finance.yahoo.com/quote/{sym}.NS/",
            "close": [round(float(x), 2) for x in df["Close"]],
            "volume": [int(x) if x == x else 0 for x in df["Volume"]],
            "pe": info.get("trailingPE"), "margin": info.get("profitMargins"),
            "rev_growth": info.get("revenueGrowth"), "high52": info.get("fiftyTwoWeekHigh"),
            "news": headlines(name),
        })
        time.sleep(0.4)
        print("ok", sym, len(stocks[-1]["news"]), "headlines")
    data = {
        "asof": dates[-1],
        "generated": dt.datetime.utcnow().strftime("%Y-%m-%d %H:%M UTC"),
        "dates": dates,
        "bench": {"sym": "NIFTY 50", "yahoo": "https://finance.yahoo.com/quote/%5ENSEI/",
                  "close": [round(float(x), 2) for x in px[BENCH]["Close"].reindex(idx).ffill()]},
        "stocks": stocks,
    }
    with open("data.js", "w") as f:
        f.write("window.DESK_DATA = " + json.dumps(data, separators=(",", ":")) + ";\n")
    print("wrote data.js", dates[0], "->", dates[-1], len(dates), "days")


if __name__ == "__main__":
    main()
