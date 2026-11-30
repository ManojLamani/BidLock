import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
export const TRIGGERS = {
  ANY_BID: "Any bid received",
  ANY_RANK_CHANGE: "Any supplier rank change",
  L1_CHANGE: "Lowest bidder (L1) change",
};
function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
function text(value, label, max = 120) {
  check(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.trim().length <= max,
    `${label} is required and must be at most ${max} characters.`,
  );
  return value.trim().replace(/\s+/g, " ");
}
function integer(value, label, max = 1440) {
  check(
    Number.isInteger(Number(value)) &&
      Number(value) > 0 &&
      Number(value) <= max,
    `${label} must be a whole number between 1 and ${max}.`,
  );
  return Number(value);
}
function date(value, label) {
  check(
    typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      !Number.isNaN(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    `${label} must be a valid date.`,
  );
  return value;
}
function money(value, label) {
  check(
    /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(String(value)),
    `${label} must be a nonnegative amount with at most 2 decimals.`,
  );
  return Math.round(Number(value) * 100);
}
export function statusOf(auction, now) {
  if (now < auction.start_at) return "Scheduled";
  if (now < auction.close_at) return "Active";
  return auction.close_at >= auction.forced_close_at
    ? "Force Closed"
    : "Closed";
}

export function createStore(path = ":memory:", now = Date.now) {
  if (path !== ":memory:")
    mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(readFileSync(resolve(ROOT, "schema.sql"), "utf8"));
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const event = (id, type, message, time) =>
    run(
      "INSERT INTO events (auction_id, type, message, created_at) VALUES (?, ?, ?, ?)",
      id,
      type,
      message,
      time,
    );
  const auction = (id) => {
    const row = get("SELECT * FROM auctions WHERE id = ?", id);
    check(row, "Auction not found.", 404);
    return row;
  };
  const quotes = (id) =>
    all(
      `SELECT * FROM bids WHERE id IN
    (SELECT MAX(id) FROM bids WHERE auction_id = ? GROUP BY carrier)
    ORDER BY total, id`,
      id,
    ).map((bid, i) => ({ ...bid, rank: i + 1 }));
  const summary = (row, time) => {
    const current = quotes(row.id);
    return {
      ...row,
      status: statusOf(row, time),
      lowest_bid: current[0]?.total ?? null,
      suppliers: current.length,
      bid_count: get(
        "SELECT COUNT(*) AS n FROM bids WHERE auction_id = ?",
        row.id,
      ).n,
    };
  };
  const detail = (id) => ({
    ...summary(auction(id), now()),
    quotes: quotes(id),
    bids: all("SELECT * FROM bids WHERE auction_id = ? ORDER BY total, id", id),
    events: all(
      "SELECT * FROM events WHERE auction_id = ? ORDER BY id DESC",
      id,
    ),
    server_now: now(),
  });
  const transaction = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  return {
    close: () => db.close(),
    list: () => {
      const time = now();
      return {
        auctions: all("SELECT * FROM auctions ORDER BY id DESC").map((row) =>
          summary(row, time),
        ),
        server_now: time,
      };
    },
    detail,
    create(input) {
      const reference = text(input.reference, "Reference", 40);
      const name = text(input.name, "RFQ name");
      const start = Date.parse(input.start_at),
        close = Date.parse(input.close_at),
        forced = Date.parse(input.forced_close_at);
      check(
        [start, close, forced].every(Number.isFinite),
        "Valid start, close and forced close times are required.",
      );
      check(start < close, "Bid close time must be after start time.");
      check(
        forced > close,
        "Forced close time must be later than bid close time.",
      );
      check(forced > now(), "Forced close time must be in the future.");
      check(
        Object.hasOwn(TRIGGERS, input.trigger_type),
        "Select a valid extension trigger.",
      );
      const service = date(input.service_date, "Pickup / service date");
      const trigger = integer(input.trigger_minutes, "Trigger window");
      const extension = integer(input.extension_minutes, "Extension duration");
      const id = transaction(() => {
        check(
          !get("SELECT id FROM auctions WHERE reference = ?", reference),
          "Reference already exists.",
          409,
        );
        const time = now();
        const result = run(
          `INSERT INTO auctions
          (reference, name, start_at, close_at, forced_close_at, service_date, trigger_minutes, extension_minutes, trigger_type, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          reference,
          name,
          start,
          close,
          forced,
          service,
          trigger,
          extension,
          input.trigger_type,
          time,
        );
        const id = Number(result.lastInsertRowid);
        event(id, "CREATED", "British auction created.", time);
        return id;
      });
      return detail(id);
    },
    bid(id, input) {
      const carrier = text(input.carrier, "Carrier name", 80);
      const freight = money(input.freight, "Freight charges");
      const origin = money(input.origin, "Origin charges");
      const destination = money(input.destination, "Destination charges");
      const total = freight + origin + destination;
      check(total > 0, "Total quote must be greater than zero.");
      const transit = integer(input.transit_days, "Transit time", 365);
      const validity = date(input.valid_until, "Quote validity");
      transaction(() => {
        const row = auction(id),
          time = now();
        check(
          validity >= row.service_date,
          "Quote must stay valid until at least the pickup / service date.",
        );
        check(
          statusOf(row, time) === "Active",
          "Bidding is only allowed while the auction is active.",
          409,
        );
        const before = quotes(id),
          previous = before.find(
            (b) => b.carrier.toLowerCase() === carrier.toLowerCase(),
          );
        check(
          !previous || total < previous.total,
          "A revised quote must be lower than your previous total.",
          409,
        );
        run(
          `INSERT INTO bids (auction_id, carrier, freight, origin, destination, transit_days, valid_until, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          carrier,
          freight,
          origin,
          destination,
          transit,
          validity,
          time,
        );
        event(
          id,
          "BID",
          `${carrier} submitted a quote of INR ${(total / 100).toFixed(2)}.`,
          time,
        );
        const after = quotes(id);
        const ranking = (rows) =>
          JSON.stringify(
            rows
              .map((b) => [b.carrier.toLowerCase(), b.rank])
              .sort((a, b) => a[0].localeCompare(b[0])),
          );
        const triggered =
          row.trigger_type === "ANY_BID" ||
          (row.trigger_type === "ANY_RANK_CHANGE" &&
            ranking(before) !== ranking(after)) ||
          (row.trigger_type === "L1_CHANGE" &&
            before[0]?.carrier.toLowerCase() !==
              after[0]?.carrier.toLowerCase());
        if (triggered && time >= row.close_at - row.trigger_minutes * 60_000) {
          const extended = Math.min(
            row.close_at + row.extension_minutes * 60_000,
            row.forced_close_at,
          );
          if (extended > row.close_at) {
            run("UPDATE auctions SET close_at = ? WHERE id = ?", extended, id);
            event(
              id,
              "EXTENDED",
              `${TRIGGERS[row.trigger_type]} within the last ${row.trigger_minutes} minutes. Close moved from ${new Date(row.close_at).toISOString()} to ${new Date(extended).toISOString()}.`,
              time,
            );
          }
        }
      });
      return detail(id);
    },
  };
}

export function requestHandler(store, frontend) {
  return async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, "http://localhost");
      if (!url.pathname.startsWith("/api/")) return frontend(req, res);
      const match = url.pathname.match(
        /^\/api\/auctions(?:\/(\d+)(\/bids)?)?$/,
      );
      check(match, "Route not found.", 404);
      if (req.method === "GET" && !match[2])
        return send(
          200,
          match[1] ? store.detail(Number(match[1])) : store.list(),
        );
      check(
        req.method === "POST" && (!match[1] || match[2]),
        "Method not allowed.",
        405,
      );
      check(
        !req.headers.origin ||
          req.headers.origin === `http://${req.headers.host}`,
        "Cross-origin writes are not allowed.",
        403,
      );
      check(
        req.headers["content-type"]?.split(";")[0] === "application/json",
        "Use application/json.",
        415,
      );
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        check(Buffer.byteLength(body) <= 16_384, "Request is too large.", 413);
      }
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        check(false, "Invalid JSON.");
      }
      check(
        input && typeof input === "object" && !Array.isArray(input),
        "A JSON object is required.",
      );
      return send(
        201,
        match[2] ? store.bid(Number(match[1]), input) : store.create(input),
      );
    } catch (error) {
      if (!error.status) console.error(error);
      send(error.status || 500, {
        error: error.status
          ? error.message
          : "An unexpected server error occurred.",
      });
    }
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const dev = process.argv.includes("--dev");
  const store = createStore(
    process.env.DB_PATH || resolve(ROOT, "data/rfq.db"),
  );
  const vite = dev
    ? await (
        await import("vite")
      ).createServer({ root: ROOT, server: { middlewareMode: true } })
    : null;
  const types = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
  };
  const frontend = vite
    ? vite.middlewares
    : (req, res) => {
        const pathname = new URL(req.url, "http://localhost").pathname;
        const dist = resolve(ROOT, "dist");
        const file = resolve(
          dist,
          "." + decodeURIComponent(pathname === "/" ? "/index.html" : pathname),
        );
        if (!file.startsWith(dist + sep) || !existsSync(file)) {
          res.writeHead(404);
          return res.end("Not found. Run npm run build first.");
        }
        res.writeHead(200, {
          "Content-Type": types[extname(file)] || "application/octet-stream",
        });
        res.end(readFileSync(file));
      };
  const server = createServer(requestHandler(store, frontend));
  server.listen(Number(process.env.PORT || 3007), "127.0.0.1", () =>
    console.log(`RFQ running at http://127.0.0.1:${server.address().port}`),
  );
  const stop = () =>
    server.close(async () => {
      await vite?.close();
      store.close();
      process.exit(0);
    });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
