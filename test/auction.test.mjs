import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createStore, requestHandler } from "../server.mjs";

const MINUTE = 60_000,
  BASE = Date.UTC(2030, 0, 1, 10);
function fixture(t, options = {}) {
  let time = BASE;
  const store = createStore(":memory:", () => time);
  t.after(() => store.close());
  const input = {
    reference: "RFQ-001",
    name: "Bangalore to Mumbai",
    start_at: new Date(BASE - MINUTE).toISOString(),
    close_at: new Date(BASE + 10 * MINUTE).toISOString(),
    forced_close_at: new Date(BASE + 30 * MINUTE).toISOString(),
    service_date: "2030-01-02",
    trigger_minutes: 2,
    extension_minutes: 5,
    trigger_type: "ANY_BID",
    ...options,
  };
  const auction = store.create(input);
  return {
    store,
    auction,
    input,
    at: (minutes) => {
      time = BASE + minutes * MINUTE;
    },
  };
}
function quote(carrier = "Carrier A", freight = "100.00", overrides = {}) {
  return {
    carrier,
    freight,
    origin: "0",
    destination: "0",
    transit_days: 2,
    valid_until: "2030-01-03",
    ...overrides,
  };
}

test("validates forced close, dates, configuration and unique references", (t) => {
  const { store, input } = fixture(t);
  assert.throws(
    () => store.create({ ...input, reference: "rfq-001" }),
    /already exists/,
  );
  assert.throws(
    () => store.create({ ...input, forced_close_at: input.close_at }),
    /later than/,
  );
  assert.throws(
    () => store.create({ ...input, start_at: "invalid" }),
    /Valid start/,
  );
  assert.throws(
    () => store.create({ ...input, service_date: "2030-02-30" }),
    /valid date/,
  );
  assert.throws(
    () => store.create({ ...input, trigger_minutes: 0 }),
    /whole number/,
  );
  assert.throws(
    () => store.create({ ...input, trigger_type: "UNKNOWN" }),
    /valid extension trigger/,
  );
  assert.equal(store.list().auctions.length, 1);
});

test("quotes must stay valid until the pickup / service date", (t) => {
  const { store, auction } = fixture(t);
  assert.throws(
    () => store.bid(auction.id, quote("Carrier A", "100", { valid_until: "2030-01-01" })),
    /pickup \/ service date/,
  );
  assert.equal(store.detail(auction.id).bid_count, 0);
  assert.equal(
    store.bid(auction.id, quote("Carrier A", "100", { valid_until: "2030-01-02" })).bid_count,
    1,
  );
});

test("bids outside the trigger window do not extend; boundary bids do", (t) => {
  const { store, auction, at } = fixture(t);
  store.bid(auction.id, quote());
  assert.equal(store.detail(auction.id).close_at, BASE + 10 * MINUTE);
  at(8);
  const result = store.bid(auction.id, quote("Carrier B", "90"));
  assert.equal(result.close_at, BASE + 15 * MINUTE);
  assert.match(result.events[0].message, /Any bid received/);
  assert.equal(result.events[0].type, "EXTENDED");
});

test("extensions cap at forced close and bidding stops exactly there", (t) => {
  const { store, auction, at } = fixture(t, {
    forced_close_at: new Date(BASE + 12 * MINUTE).toISOString(),
  });
  at(8);
  assert.equal(store.bid(auction.id, quote()).close_at, BASE + 12 * MINUTE);
  at(11);
  const result = store.bid(auction.id, quote("Carrier B", "95"));
  assert.equal(result.events.filter((e) => e.type === "EXTENDED").length, 1);
  at(12);
  assert.equal(store.detail(auction.id).status, "Force Closed");
  assert.throws(
    () => store.bid(auction.id, quote("Carrier C", "80")),
    /only allowed/,
  );
});

test("scheduled and normally closed auctions reject bids", (t) => {
  const { store, auction, at } = fixture(t, {
    start_at: new Date(BASE + MINUTE).toISOString(),
  });
  assert.equal(auction.status, "Scheduled");
  assert.throws(() => store.bid(auction.id, quote()), /only allowed/);
  at(1);
  assert.equal(store.detail(auction.id).status, "Active");
  at(10);
  assert.equal(store.detail(auction.id).status, "Closed");
  assert.throws(() => store.bid(auction.id, quote()), /only allowed/);
});

test("any-rank trigger ignores price changes that leave rankings unchanged", (t) => {
  const { store, auction, at } = fixture(t, {
    trigger_type: "ANY_RANK_CHANGE",
  });
  store.bid(auction.id, quote("A", "100"));
  store.bid(auction.id, quote("B", "200"));
  at(8);
  assert.equal(
    store.bid(auction.id, quote("B", "180")).close_at,
    BASE + 10 * MINUTE,
  );
  const result = store.bid(auction.id, quote("B", "90"));
  assert.equal(result.close_at, BASE + 15 * MINUTE);
  assert.equal(result.quotes[0].carrier, "B");
  assert.match(result.events[0].message, /supplier rank change/);
});

test("L1 trigger extends only when the leading supplier changes", (t) => {
  const { store, auction, at } = fixture(t, { trigger_type: "L1_CHANGE" });
  store.bid(auction.id, quote("A", "100"));
  at(8);
  assert.equal(
    store.bid(auction.id, quote("B", "120")).close_at,
    BASE + 10 * MINUTE,
  );
  assert.equal(
    store.bid(auction.id, quote("A", "99")).close_at,
    BASE + 10 * MINUTE,
  );
  const result = store.bid(auction.id, quote("B", "90"));
  assert.equal(result.close_at, BASE + 15 * MINUTE);
  assert.match(result.events[0].message, /Lowest bidder/);
});

test("money is exact; latest supplier quotes determine ranks; ties favor earlier bids", (t) => {
  const { store, auction } = fixture(t);
  store.bid(auction.id, quote("A", "0.10", { origin: "0.20" }));
  const tied = store.bid(auction.id, quote("B", "0.30"));
  assert.equal(tied.quotes[0].total, 30);
  assert.equal(tied.quotes[0].carrier, "A");
  const revised = store.bid(auction.id, quote("a", "0.25"));
  assert.equal(revised.suppliers, 2);
  assert.equal(revised.bids.length, 3);
  assert.equal(revised.quotes[0].total, 25);
  assert.deepEqual(
    revised.bids.map((b) => b.total),
    [25, 30, 30],
  );
  assert.throws(() => store.bid(auction.id, quote("A", "0.25")), /lower than/);
  assert.throws(() => store.bid(auction.id, quote("C", "1.234")), /2 decimals/);
  assert.throws(() => store.bid(auction.id, quote("C", "-1")), /nonnegative/);
  assert.throws(
    () => store.bid(auction.id, quote("C", "0")),
    /greater than zero/,
  );
  assert.throws(
    () => store.bid(auction.id, quote("C", "1", { transit_days: 0 })),
    /whole number/,
  );
  assert.equal(store.detail(auction.id).bids.length, 3);
  assert.equal(
    store.detail(auction.id).events.filter((e) => e.type === "BID").length,
    3,
  );
});

test("HTTP API handles concurrent bids without losing extensions and rejects invalid requests", async (t) => {
  const { store, auction, at } = fixture(t, {
    trigger_minutes: 10,
    forced_close_at: new Date(BASE + 17 * MINUTE).toISOString(),
  });
  at(8);
  const server = createServer(
    requestHandler(store, (_req, res) => {
      res.end("frontend");
    }),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const base = `http://127.0.0.1:${server.address().port}/api/auctions`;
  const submit = (carrier) =>
    fetch(`${base}/${auction.id}/bids`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(quote(carrier)),
    });
  const responses = await Promise.all([submit("A"), submit("B")]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [201, 201],
  );
  const result = await (await fetch(`${base}/${auction.id}`)).json();
  assert.equal(result.close_at, BASE + 17 * MINUTE);
  assert.equal(result.bid_count, 2);
  assert.equal(result.events.filter((e) => e.type === "EXTENDED").length, 2);
  assert.equal((await (await fetch(base)).json()).auctions.length, 1);
  assert.equal((await fetch(`${base}/999`)).status, 404);
  assert.equal(
    (
      await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(base, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://other.example",
        },
        body: "{}",
      })
    ).status,
    403,
  );
});
