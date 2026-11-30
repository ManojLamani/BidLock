# British Auction RFQ

A minimal React + Node.js + SQLite implementation of British auction bidding.
No Express, ORM, UI library, authentication service, or external database is needed.

## Run

Requires Node.js 24 or newer.

```sh
npm install
npm run dev
```

Open **http://127.0.0.1:3007**. Create an RFQ, select **View**, then submit quotes using different carrier names. Use the same carrier name to revise a supplier's quote downward. New workspaces start empty.

For a production frontend build served by the same Node server:

```sh
npm run build
npm start
```

Run the bidding-rule and HTTP API tests:

```sh
npm test
```

The SQLite file is created at `data/rfq.db` and persists between restarts. `PORT` and `DB_PATH` optionally override the server port and database path. The server listens on the local computer only.

## Assignment coverage

| Requirement                 | Implementation                                                                  |
| --------------------------- | ------------------------------------------------------------------------------- |
| Create British auction RFQs | Name, reference, start, current close, forced close, service date               |
| Configurable extensions     | Trigger window X, duration Y, one of all three supported trigger types          |
| Supplier quote              | Carrier, freight/origin/destination charges, transit days, quote validity       |
| Auction listing             | Reference/name, lowest bid, current close, forced close, status                 |
| Auction details             | Current supplier rankings, every submitted quote sorted by price, configuration |
| Activity log                | Bid submissions, extensions, extension reasons and old/new close times          |
| Validation                  | Forced close later than initial close; extensions capped at forced close        |
| Deliverables                | Architecture below, `schema.sql`, `server.mjs`, React frontend in `src/`        |

## Simple HLD

```mermaid
flowchart LR
    Browser[React frontend] -->|JSON HTTP API| Server[Node.js server]
    Server -->|SQL transactions| DB[(SQLite database)]
    Browser -->|Poll every 3 seconds| Server
    Server -->|Vite in development / dist in production| Browser
```

The server owns time checks, validation, ranking and extension decisions. The client displays data, submits forms and polls for updates. No background scheduler is required: the server computes status from its clock and refuses bids outside the active window.

### Bid submission flow

```mermaid
sequenceDiagram
    actor Supplier
    participant UI as React frontend
    participant API as Node.js server
    participant DB as SQLite
    Supplier->>UI: Fill quote form, submit
    UI->>API: POST /api/auctions/:id/bids
    API->>API: Validate fields (amounts, transit, validity >= service date)
    API->>DB: BEGIN IMMEDIATE
    API->>DB: Load auction, check status is Active
    API->>DB: Read current ranks (before)
    API->>DB: Insert bid, log BID event
    API->>DB: Read new ranks (after)
    alt Trigger met and now within last X minutes
        API->>DB: close_at = min(close_at + Y, forced_close_at)
        API->>DB: Log EXTENDED event with reason
    end
    API->>DB: COMMIT
    API-->>UI: Updated auction, ranks, activity log
    UI-->>Supplier: New L1/L2/L3 and close time
```

A bid runs inside one `BEGIN IMMEDIATE` transaction: check auction status, read current supplier ranks, validate the quote, insert the bid, recalculate ranks, optionally update the close time, and write audit events. This keeps the bid, extension and activity log consistent and serializes competing writes. SQLite is suitable for this small local app; a multi-server deployment would need a shared database and equivalent row locking.

## Database schema

The executable schema is in **schema.sql**.

```mermaid
erDiagram
    auctions ||--o{ bids : receives
    auctions ||--o{ events : records
    auctions {
        integer id PK
        text reference UK
        text name
        integer start_at
        integer close_at
        integer forced_close_at
        text service_date
        integer trigger_minutes
        integer extension_minutes
        text trigger_type
        integer created_at
    }
    bids {
        integer id PK
        integer auction_id FK
        text carrier
        integer freight
        integer origin
        integer destination
        integer total "generated sum"
        integer transit_days
        text valid_until
        integer created_at
    }
    events {
        integer id PK
        integer auction_id FK
        text type
        text message
        integer created_at
    }
```

Money uses integer paise; the UI displays INR. Timestamps use UTC epoch milliseconds and the browser displays local times. Dates such as quote validity use `YYYY-MM-DD`.

## Bidding rules and assumptions

- A bid is accepted only when `start <= server time < current close`.
- Trigger window: `current close - X minutes <= server time < current close`.
- A qualifying bid extends the **current close by Y minutes**, capped at forced close. Each bid can extend once. Later bids evaluate the updated window.
- `ANY_BID`: every accepted bid in the window qualifies.
- `ANY_RANK_CHANGE`: the supplier-to-rank mapping must change. A new supplier entering the rankings counts as a change.
- `L1_CHANGE`: the identity of the lowest-priced carrier must change. The first supplier becoming L1 also counts.
- Rank by **total charges**, ascending. The latest quote for each carrier is current; previous quotes remain in bid history. Equal totals favor the earlier submitted current quote.
- Quote validity must be on or after the pickup / service date.
- Carrier names identify suppliers and are case insensitive for ordinary ASCII names. A revision must lower that supplier's previous total; suppliers need not undercut the global lowest quote.
- Status is Scheduled, Active, Closed, or Force Closed. Force Closed means the close reached the forced-close cap. If a normal close occurs first, it stays Closed even after the forced-close timestamp passes.
- No login or roles are implemented. This is a local demonstration, not an internet-ready multi-user service.

## API

| Method | Route                    | Purpose                                                  |
| ------ | ------------------------ | -------------------------------------------------------- |
| GET    | `/api/auctions`          | List auctions with status and lowest bid                 |
| POST   | `/api/auctions`          | Create an RFQ                                            |
| GET    | `/api/auctions/:id`      | Auction details, ranked quotes, full bid history, events |
| POST   | `/api/auctions/:id/bids` | Submit or revise a carrier quote                         |

POST bodies are JSON. RFQ fields: `reference`, `name`, ISO timestamps `start_at`, `close_at`, `forced_close_at`, date `service_date`, positive integers `trigger_minutes`, `extension_minutes`, and `trigger_type` (`ANY_BID`, `ANY_RANK_CHANGE`, or `L1_CHANGE`). Bid fields: `carrier`, decimal amounts `freight`, `origin`, `destination`, integer `transit_days`, date `valid_until`. API response money is in integer paise.
