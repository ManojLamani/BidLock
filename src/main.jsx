import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const rules = {
  ANY_BID: "Any bid received",
  ANY_RANK_CHANGE: "Any supplier rank change",
  L1_CHANGE: "Lowest bidder (L1) change",
};
const money = (value) =>
  value == null
    ? "No bids yet"
    : new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
      }).format(value / 100);
const when = (value) =>
  new Date(value).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const localInput = (value) => {
  const d = new Date(value);
  return new Date(d - d.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
};
// Event messages store close times as ISO UTC; show them in the viewer's local time.
const localTimes = (message) =>
  message.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (iso) =>
    new Date(iso).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }),
  );
const day = (value) =>
  new Date(value + "T00:00:00").toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
const badge = (status) => (
  <span className={"badge " + status.toLowerCase().replaceAll(" ", "-")}>
    {status}
  </span>
);

async function api(path = "", data) {
  const response = await fetch(
    "/api/auctions" + path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : undefined,
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed.");
  return result;
}
function Field({ label, ...props }) {
  return (
    <label>
      {label}
      <input required {...props} />
    </label>
  );
}

function CreateAuction({ onClose, onCreated }) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [base] = useState(Date.now());
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const data = Object.fromEntries(new FormData(event.currentTarget));
    for (const key of ["start_at", "close_at", "forced_close_at"])
      data[key] = new Date(data[key]).toISOString();
    const problem =
      data.close_at <= data.start_at
        ? "Bid close time must be after start time."
        : data.forced_close_at <= data.close_at
          ? "Forced close time must be later than bid close time."
          : "";
    if (problem) {
      setError(problem);
      setBusy(false);
      return;
    }
    try {
      onCreated(await api("", data));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-title"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <header className="section-heading">
          <div>
            <p className="eyebrow">NEW RFQ</p>
            <h2 id="create-title">Create British auction</h2>
          </div>
          <button
            className="text-button"
            onClick={onClose}
            aria-label="Close creation form"
          >
            Close
          </button>
        </header>
        <form onSubmit={submit}>
          <div className="form-grid">
            <Field
              autoFocus
              label="RFQ name"
              name="name"
              maxLength="120"
              placeholder="Bangalore to Mumbai freight"
            />
            <Field
              label="Reference ID"
              name="reference"
              maxLength="40"
              placeholder="RFQ-001"
            />
            <Field
              label="Bid start"
              name="start_at"
              type="datetime-local"
              defaultValue={localInput(base - 60_000)}
            />
            <Field
              label="Bid close"
              name="close_at"
              type="datetime-local"
              defaultValue={localInput(base + 60 * 60_000)}
            />
            <Field
              label="Forced close"
              name="forced_close_at"
              type="datetime-local"
              defaultValue={localInput(base + 120 * 60_000)}
            />
            <Field
              label="Pickup / service date"
              name="service_date"
              type="date"
              defaultValue={localInput(base + 86_400_000).slice(0, 10)}
            />
          </div>
          <div className="config">
            <h3>British auction configuration</h3>
            <p className="muted">
              Qualifying activity extends bidding, up to the forced close.
            </p>
            <div className="form-grid">
              <Field
                label="Trigger window X (minutes)"
                name="trigger_minutes"
                type="number"
                min="1"
                max="1440"
                step="1"
                defaultValue="10"
              />
              <Field
                label="Extension Y (minutes)"
                name="extension_minutes"
                type="number"
                min="1"
                max="1440"
                step="1"
                defaultValue="5"
              />
            </div>
            <label>
              Extension trigger
              <select name="trigger_type">
                {Object.entries(rules).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <footer className="form-actions">
            <button type="button" className="secondary" onClick={onClose}>
              Cancel
            </button>
            <button disabled={busy}>
              {busy ? "Creating…" : "Create auction"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

function BidForm({ auction, onBid }) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      onBid(
        await api(
          `/${auction.id}/bids`,
          Object.fromEntries(new FormData(form)),
        ),
      );
      form.reset();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel bid-form">
      <h3>Submit a supplier quote</h3>
      <p className="muted">
        Use the same carrier name to lower an existing quote.
      </p>
      <form onSubmit={submit}>
        <fieldset disabled={auction.status !== "Active" || busy}>
          <Field
            label="Carrier name"
            name="carrier"
            maxLength="80"
            placeholder="Your carrier / supplier"
          />
          <Field
            label="Freight charges (₹)"
            name="freight"
            type="number"
            min="0"
            max="9999999999.99"
            step="0.01"
          />
          <div className="form-grid">
            <Field
              label="Origin charges (₹)"
              name="origin"
              type="number"
              min="0"
              max="9999999999.99"
              step="0.01"
              defaultValue="0"
            />
            <Field
              label="Destination charges (₹)"
              name="destination"
              type="number"
              min="0"
              max="9999999999.99"
              step="0.01"
              defaultValue="0"
            />
            <Field
              label="Transit time (days)"
              name="transit_days"
              type="number"
              min="1"
              max="365"
              step="1"
            />
            <Field
              label="Quote valid until"
              name="valid_until"
              type="date"
              min={auction.service_date}
              title="Must be on or after the pickup / service date"
            />
          </div>
          <button className="wide" disabled={busy}>
            {busy ? "Submitting…" : "Submit quote"}
          </button>
        </fieldset>
        {auction.status !== "Active" && (
          <p className="muted">
            Bidding is{" "}
            {auction.status === "Scheduled" ? "not open yet" : "closed"}.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

function Quotes({ rows, history = false }) {
  if (!rows.length)
    return (
      <p className="empty-inline">The first supplier quote will appear here.</p>
    );
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {!history && <th>Rank</th>}
            <th>Carrier</th>
            <th>Total quote</th>
            <th>Charges: freight / origin / destination</th>
            <th>Transit</th>
            <th>Valid until</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.id}>
              {!history && (
                <td>
                  <span className={b.rank === 1 ? "rank leader" : "rank"}>
                    L{b.rank}
                  </span>
                </td>
              )}
              <td>{b.carrier}</td>
              <td className="amount">{money(b.total)}</td>
              <td className="charge-detail">
                {money(b.freight)} / {money(b.origin)} / {money(b.destination)}
              </td>
              <td>{b.transit_days} days</td>
              <td>{day(b.valid_until)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function App() {
  const [auctions, setAuctions] = useState([]),
    [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState(null),
    [creating, setCreating] = useState(false);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true),
    [clock, setClock] = useState(Date.now());
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const list = await api();
        const current = selected ? await api(`/${selected}`) : null;
        if (cancelled) return;
        setAuctions(list.auctions);
        setOffset(list.server_now - Date.now());
        setError("");
        if (current) setDetail(current);
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selected]);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  function update(auction, message) {
    setSelected(auction.id);
    setDetail(auction);
    setCreating(false);
    setNotice(message);
    setAuctions((previous) => [
      auction,
      ...previous.filter((a) => a.id !== auction.id),
    ]);
  }
  const remaining = detail
    ? Math.max(0, Math.ceil((detail.close_at - clock - offset) / 1000))
    : 0;
  const countdown = `${Math.floor(remaining / 3600)}h ${Math.floor((remaining % 3600) / 60)}m ${remaining % 60}s`;
  return (
    <>
      <nav>
        <div className="brand">
          <span className="brand-mark">R</span> RFQ{" "}
          <span className="brand-subtitle">/ Procurement workspace</span>
        </div>
        <span className="local-label">Local workspace</span>
      </nav>
      <main>
        <header className="page-heading">
          <div>
            <p className="eyebrow">SUPPLIER SOURCING</p>
            <h1>British auctions</h1>
            <p className="muted">
              Competitive quotes. Transparent rankings. Fair closing times.
            </p>
          </div>
          <button onClick={() => setCreating(true)}>+ Create RFQ</button>
        </header>
        <div className="workspace-note">
          <span>
            All amounts in INR · Times in{" "}
            {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </span>
          <span>Updates every 3 seconds</span>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <div className="notice" role="status">
            {notice}
            <button
              className="text-button"
              aria-label="Dismiss notification"
              onClick={() => setNotice("")}
            >
              Dismiss
            </button>
          </div>
        )}
        <section className="panel auction-list">
          <header className="section-heading">
            <h2>
              Auctions <span className="count">{auctions.length}</span>
            </h2>
            <span className="muted">Select an RFQ to view or bid</span>
          </header>
          {!auctions.length ? (
            <div className="empty">
              <div className="empty-symbol">◇</div>
              <h3>
                {loading
                  ? "Loading auctions…"
                  : "Your next auction starts here"}
              </h3>
              <p className="muted">
                Create an RFQ, set the bidding window, and start receiving
                supplier quotes.
              </p>
              {!loading && (
                <button className="secondary" onClick={() => setCreating(true)}>
                  Create your first RFQ
                </button>
              )}
            </div>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>RFQ / Reference</th>
                    <th>Lowest bid</th>
                    <th>Current close</th>
                    <th>Forced close</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {auctions.map((a) => (
                    <tr
                      key={a.id}
                      className={selected === a.id ? "selected-row" : ""}
                    >
                      <td>
                        <strong>{a.name}</strong>
                        <small>{a.reference}</small>
                      </td>
                      <td className="amount">{money(a.lowest_bid)}</td>
                      <td>{when(a.close_at)}</td>
                      <td>{when(a.forced_close_at)}</td>
                      <td>{badge(a.status)}</td>
                      <td>
                        <button
                          className="text-button"
                          aria-label={`View ${a.reference}`}
                          onClick={() => {
                            setSelected(a.id);
                            setDetail(null);
                            setNotice("");
                          }}
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        {selected && !detail && (
          <p className="muted" role="status">
            Loading auction details…
          </p>
        )}
        {detail && (
          <section className="auction-detail">
            <header className="detail-heading">
              <div>
                <p className="eyebrow">{detail.reference}</p>
                <h2>{detail.name}</h2>
                <p className="muted">
                  Pickup / service: {day(detail.service_date)} · Starts{" "}
                  {when(detail.start_at)}
                </p>
              </div>
              <div className="closing">
                {badge(detail.status)}
                <strong>
                  {detail.status === "Active"
                    ? countdown
                    : when(detail.close_at)}
                </strong>
                <span className="muted">
                  {detail.status === "Active"
                    ? "remaining · closes " + when(detail.close_at)
                    : "Bid close time"}
                </span>
              </div>
            </header>
            <div className="config-strip">
              <div>
                <span>Trigger window</span>
                <strong>{detail.trigger_minutes} minutes</strong>
              </div>
              <div>
                <span>Extension duration</span>
                <strong>{detail.extension_minutes} minutes</strong>
              </div>
              <div>
                <span>Extension trigger</span>
                <strong>{rules[detail.trigger_type]}</strong>
              </div>
              <div>
                <span>Forced close</span>
                <strong>{when(detail.forced_close_at)}</strong>
              </div>
            </div>
            <div className="detail-grid">
              <div className="detail-main">
                <section className="panel">
                  <header className="section-heading">
                    <h3>Supplier rankings</h3>
                    <span className="muted">
                      {detail.suppliers} suppliers · {detail.bid_count} bids
                    </span>
                  </header>
                  <Quotes rows={detail.quotes} />
                  {detail.bids.length > 0 && (
                    <details>
                      <summary>
                        All submitted quotes ({detail.bids.length})
                      </summary>
                      <Quotes rows={detail.bids} history />
                    </details>
                  )}
                </section>
                <section className="panel">
                  <header className="section-heading">
                    <h3>Activity log</h3>
                  </header>
                  <ol className="timeline">
                    {detail.events.map((e) => (
                      <li key={e.id}>
                        <span
                          className={
                            "event-marker " +
                            (e.type === "EXTENDED" ? "extension" : "")
                          }
                        ></span>
                        <div>
                          <strong>
                            {e.type === "EXTENDED"
                              ? "Bidding extended"
                              : e.type === "BID"
                                ? "Quote received"
                                : "Auction created"}
                          </strong>
                          <p>{localTimes(e.message)}</p>
                          <time>{when(e.created_at)}</time>
                        </div>
                      </li>
                    ))}
                  </ol>
                </section>
              </div>
              <BidForm
                key={detail.id}
                auction={detail}
                onBid={(a) =>
                  update(
                    a,
                    "Quote submitted successfully. Rankings and closing time have been updated.",
                  )
                }
              />
            </div>
          </section>
        )}
        <footer className="page-footer">
          British auction RFQ system{" "}
          <span>Extensions never exceed the forced close.</span>
        </footer>
      </main>
      {creating && (
        <CreateAuction
          onClose={() => setCreating(false)}
          onCreated={(a) =>
            update(
              a,
              "RFQ created. Suppliers can submit quotes during its bidding window.",
            )
          }
        />
      )}
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
