// ─────────────────────────────────────────────────────────────────────────────
// TradingView → Alpaca Auto-Trader
// Reads all secrets from environment variables — never hardcode keys
// Deploy on Railway.app for free, runs 24/7 without your PC
// ─────────────────────────────────────────────────────────────────────────────

const express = require("express");
const Alpaca  = require("@alpacahq/alpaca-trade-api");

const app = express();
app.use(express.json());

// ─── CONFIG FROM ENV VARIABLES (set these in Railway dashboard) ──────────────
const ALPACA_KEY    = process.env.ALPACA_KEY_ID;
const ALPACA_SECRET = process.env.ALPACA_SECRET_KEY;
const SECRET_TOKEN  = process.env.WEBHOOK_SECRET || "changeme";
const IS_PAPER      = process.env.PAPER_TRADING !== "false";

if (!ALPACA_KEY || !ALPACA_SECRET) {
  console.error("Missing ALPACA_KEY_ID or ALPACA_SECRET_KEY env variables");
  process.exit(1);
}

const alpaca = new Alpaca({
  keyId:     ALPACA_KEY,
  secretKey: ALPACA_SECRET,
  paper:     IS_PAPER,
  baseUrl:   IS_PAPER
    ? "https://paper-api.alpaca.markets"
    : "https://api.alpaca.markets"
});

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

async function getPosition(ticker) {
  try { return await alpaca.getPosition(ticker); }
  catch { return null; }
}

app.post("/webhook", async (req, res) => {
  if (req.query.token !== SECRET_TOKEN) {
    log("Unauthorized webhook hit");
    return res.status(401).json({ error: "Unauthorized" });
  }

  const payload = req.body;
  log(`Alert received: ${JSON.stringify(payload)}`);
  const { action, ticker, shares, stop, target, price } = payload;

  if (!action || !ticker) return res.status(400).json({ error: "Missing action or ticker" });

  try {
    if (action === "buy") {
      const qty = parseInt(shares);
      if (!qty || qty <= 0) return res.status(400).json({ error: "Invalid shares" });

      const existing = await getPosition(ticker);
      if (existing) {
        log(`Already holding ${ticker}, skipping`);
        return res.json({ status: "skipped", reason: "already_in_position" });
      }

      const account = await alpaca.getAccount();
      const buyingPower = parseFloat(account.buying_power);
      const estCost = qty * parseFloat(price || 0);
      if (estCost > buyingPower) {
        log(`Not enough buying power: need ~$${estCost}, have $${buyingPower}`);
        return res.status(400).json({ error: "Insufficient buying power" });
      }

      const order = await alpaca.createOrder({
        symbol:        ticker,
        qty:           qty,
        side:          "buy",
        type:          "market",
        time_in_force: "day",
        order_class:   "bracket",
        stop_loss:   { stop_price:   parseFloat(parseFloat(stop).toFixed(2)) },
        take_profit: { limit_price:  parseFloat(parseFloat(target).toFixed(2)) }
      });

      log(`BUY ${qty}x ${ticker} | SL $${stop} | TP $${target} | ID ${order.id}`);
      return res.json({ status: "order_placed", action: "buy", ticker, qty, stop, target, order_id: order.id });
    }

    if (action === "sell") {
      const position = await getPosition(ticker);
      if (!position) {
        log(`No position in ${ticker} to sell`);
        return res.json({ status: "skipped", reason: "no_position" });
      }
      const qty = shares === "all" ? parseInt(position.qty) : parseInt(shares);
      const order = await alpaca.createOrder({
        symbol: ticker, qty, side: "sell", type: "market", time_in_force: "day"
      });
      log(`SELL ${qty}x ${ticker} | ID ${order.id}`);
      return res.json({ status: "order_placed", action: "sell", ticker, qty, order_id: order.id });
    }

    if (action === "warn") {
      log(`TREND BREAK on ${ticker}`);
      return res.json({ status: "warning_logged", ticker });
    }

    return res.status(400).json({ error: "Unknown action" });

  } catch (err) {
    log(`Error: ${err.message}`);
    return res.status(500).json({ error: err.message });
  }
});

app.get("/", (req, res) => {
  res.json({ status: "running", mode: IS_PAPER ? "paper" : "live" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => log(`Server running on port ${PORT}`));
