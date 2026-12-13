# SHG SAKHI AI API

Express and MongoDB API for authentication, SHG membership, tenant-scoped dashboard reads, and SHG profiles. No administrator account is seeded. The `platform_admin` role is reserved and has no public registration or operational endpoints.

## Requirements

- Node.js 20.19+ (Vite frontend also requires a current Node release)
- MongoDB 6+ (local or managed)

## Setup

From the repository root in PowerShell:

```powershell
Copy-Item backend\.env.example backend\.env
# Set JWT_SECRET to a private random value of at least 32 characters.
npm --prefix backend install
npm --prefix backend run dev
```

Set `MONGODB_URI`, `JWT_SECRET`, and `FRONTEND_ORIGIN` for the deployment. The API refuses to start without a sufficiently long secret, a valid origin, or a successful MongoDB connection. Production cookies are Secure and HttpOnly; deploy the frontend and API on the same site, or configure a deliberate same-site cookie/CORS deployment before using cross-site hosting. If deployed behind a trusted reverse proxy, set `TRUST_PROXY_HOPS` to the exact number of trusted proxy hops; leave it at `0` for direct connections.

## API

JSON request bodies are required where shown. Authentication is a JWT in an HttpOnly, SameSite=Lax cookie; browser mutations require the exact configured `Origin`. The API does not accept a client-supplied tenant ID for tenant-scoped operations.

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/api/auth/register/leader` | Public, rate-limited | Create a leader and their SHG together |
| POST | `/api/auth/register/member` | Public, rate-limited | Join the SHG associated with a valid invitation code |
| POST | `/api/auth/login` | Public, rate-limited | Authenticate by email and password |
| POST | `/api/auth/logout` | Authenticated | Invalidate all current user sessions and clear cookie |
| GET | `/api/auth/me` | Authenticated | Return the current safe user profile |
| GET | `/api/shgs/me` | Authenticated | Read current user's SHG profile |
| PUT | `/api/shgs/me` | SHG leader | Update own SHG profile |
| GET | `/api/shgs/me/members` | SHG leader | List active members in own SHG |
| POST | `/api/shgs/invite-codes` | SHG leader | Generate a one-time-display invitation code |
| GET | `/api/dashboard/summary` | Authenticated | Tenant-scoped summary (leaders) or own work/payments (members) |
| GET | `/api/dashboard/reports` | SHG leader | Filtered order, production, quality, receivable, and settlement summaries from saved records |
| GET, POST | `/api/customer-receivables` | SHG leader | List invoices or record a leader-entered INR receivable for an accepted order |
| GET | `/api/customer-receivables/:receivableId` | Owning SHG leader | Read invoice balance, actual receipts, and audit history |
| POST | `/api/customer-receivables/:receivableId/receipts` | Owning SHG leader | Record an actual partial or full receipt; overpayment is rejected |
| POST | `/api/customer-receivables/:receivableId/void` | Owning SHG leader | Audit-void an unpaid invoice without deleting its record |
| GET, POST | `/api/member-settlements` | SHG leader | List settlement proposals or submit a leader-entered proposal with work and approved-quality evidence |
| GET | `/api/member-settlements/:proposalId` | Proposal's SHG leader | Read a proposal, approval state, payment history, and audit history |
| POST | `/api/member-settlements/:proposalId/approve` | Proposal's SHG leader | Explicitly approve the proposed amount; does not record a transfer |
| POST | `/api/member-settlements/:proposalId/reject` | Proposal's SHG leader | Reject a proposal and release its work-task claims |
| POST | `/api/member-settlements/:proposalId/payments` | Proposal's SHG leader | Record actual payment with date, method, and evidence |
| GET | `/api/member-settlements/me` | SHG member | Read only the authenticated member's own settlement summary and history |
| POST | `/api/orders` | SHG leader | Create an order in `received` status |
| GET | `/api/orders` | SHG leader | List own SHG orders with pagination and optional status filtering |
| GET | `/api/orders/:orderId` | SHG leader | Read one own-SHG order and its audit history |
| PATCH | `/api/orders/:orderId` | SHG leader | Update order number, product, quantity, or deadline |
| PATCH | `/api/orders/:orderId/status` | SHG leader | Request an allowed status transition |
| PATCH | `/api/orders/:orderId/assign` | SHG leader | Assign active members from the same SHG |
| POST | `/api/order-proposals` | SHG leader | Persist an expiring, tenant-scoped order proposal without creating an order |
| GET | `/api/order-proposals/:proposalId` | Proposal's SHG leader | Read proposal state for approval reconciliation |
| POST | `/api/order-proposals/:proposalId/approve` | Proposal's SHG leader | Explicitly approve and persist the proposed order |
| PATCH | `/api/work-tasks/:taskId/progress` | Assigned SHG member | Update progress on own editable task |

Invitation codes expire after a bounded number of days, have a bounded usage limit, are generated using a cryptographically secure random source, and are stored only as SHA-256 hashes. An invitation code is returned only when first generated.

### Request and response contracts

Send `Content-Type: application/json` with JSON bodies. Passwords must be 12–128 characters and contain lowercase, uppercase, and numeric characters. Registration rejects unknown fields, including any client-supplied `role` or `shgId`.

Leader registration:

```json
{
  "name": "Leader name",
  "email": "leader@example.org",
  "phone": "",
  "password": "<private password>",
  "shg": {
    "name": "Group name",
    "location": "District, State",
    "registrationNumber": "",
    "description": ""
  }
}
```

Member registration: `{ "name", "email", "phone", "password", "inviteCode" }`. Login: `{ "email", "password" }`. The `login` and registration responses return `{ "user": { "id", "name", "email", "phone", "role", "shgId", "accountStatus" } }` and set the HttpOnly session cookie; password hashes and JWTs are not returned in JSON.

Invite generation accepts optional integer `expiresInDays` (1–30, default 7) and `usageLimit` (1–100, default 1). The response contains the raw code once, plus its expiry and usage limit. SHG profile updates accept only `name`, `registrationNumber`, `location`, and `description`.

`GET /api/dashboard/summary` returns leader metrics, orders, actual order-status counts, task-based production progress, and member activity for the authenticated SHG. For a member it returns only that member's assigned tasks and legacy payment records. `/api/dashboard/reports` is leader-only, derives tenant scope from the verified session, and returns saved order, task, approved-inspection, receivable, and settlement data with optional date/order/member/status filters. Its invoice and settlement amounts distinguish invoiced, received, proposed, approved, paid, and outstanding values. Empty collections and zero counts indicate no matching records; they are not errors. Other errors use `{ "error": { "code", "message" } }`. Common statuses are 400 (invalid input), 401 (unauthenticated), 403 (role/origin denied), 404 (not found or outside the caller's scope), 409 (conflict), and 429 (rate limited).

### Order operations and audit

Order creation accepts only `orderNumber`, `product`, `quantity`, and optional ISO 8601 `deadline`; status always starts as `received`. List query parameters are `page` (default 1), `limit` (default 20, maximum 100), and optional model-defined `status`. Order updates accept only `orderNumber`, `product`, `quantity`, and `deadline`; sending `deadline: null` clears the deadline. The status endpoint accepts only `{ "status": "..." }`, and the assignment endpoint accepts only `{ "assignedMemberIds": ["..."] }`.

The allowed status transitions are `received` to `accepted` or `cancelled`; `accepted` to `in_production` or `cancelled`; `in_production` to `quality_check`; `quality_check` to `in_production` or `ready`; and `ready` to `completed`. `cancelled` and `completed` are terminal. Acceptance and cancellation are explicit leader status-transition requests, not automatic creation behavior.

Order audit entries are embedded in the order document and are written atomically with order creation or each mutation. Entries contain the action, authenticated actor ID, timestamp, and relevant before/after values. Audit data is server-generated; request bodies cannot set it. Order writes use the Mongoose version key as a compare-and-swap condition so stale concurrent updates return a conflict. SHG scope is derived from the authenticated user for every order read and write. Assignment accepts only unique, valid IDs for active members in that SHG.

This design avoids multi-document transactions for order/audit consistency and works with the standalone in-memory MongoDB used in tests. Assignment eligibility is read from the user collection before the atomic order update. The current API has no operation that changes a user's role or SHG, but any future account-status or membership mutation that must be serialized against assignment should coordinate those writes (for example with transactions on a replica set). Embedded audit history is also subject to MongoDB's 16 MiB document limit; high-volume history should move to a separate append-only collection with transactional or otherwise recoverable writes.

Order proposals are stored in MongoDB with the authenticated leader ID, SHG ID, request trace ID, validated order fields, expiry, and approval state. The API does not accept client-supplied tenant ownership or approval state. Approval is an explicit POST and can only be performed by the proposal's original leader; expired and consumed proposals are rejected. The order stores a unique `sourceProposalId`, so concurrent approval retries cannot create multiple orders. If a process stops after order insertion but before proposal consumption is recorded, a later approval retry recovers the order by that unique key and completes the proposal state. No multi-document transaction is required for this recovery path. Proposal records are not automatically deleted, preserving consumed state for restart/reconciliation.

## Tenant and record-access rules

User `shgId` is derived from the authenticated database record. Leader dashboard queries are constrained to that ID. Member work and payment reads additionally require the authenticated member's own user ID. Business models require `shgId`, and tenant query helpers add the authenticated tenant to record lookups. Future write routes must use the authenticated user's `shgId` and must not accept one from request payloads.

Dashboard orders, payment summaries, and work tasks are real database reads. Customer receivables and receipts use a separate append-only INR ledger and are not inferred from costing recommendations. Member settlement proposals require leader-entered amounts and supporting basis, completed tasks, and approved task-linked inspection evidence; no wage or commission formula is assumed. Approval and actual payment are separate audited actions, and actual payments require payment evidence. The legacy `Payment` model remains separate for compatibility.

The built-in authentication rate limiter uses in-process memory. Before running multiple API instances, configure a shared rate-limit store and set trusted proxy configuration appropriately for the hosting network.

## Tests

```powershell
npm --prefix backend test
npm --prefix backend run check
```

The backend tests include isolated invoice/receipt and member-settlement flows, duplicate invoice references, role and tenant isolation, and reports aggregation.

Authentication integration tests use an ephemeral MongoDB test server. They do not prove that the configured production MongoDB is reachable or correctly secured; registration against a real deployment must be verified separately.

Run the frontend in a second PowerShell window from the repository root:

```powershell
npm --prefix frontend install
npm --prefix frontend run dev
```

The Vite development server proxies `/api` to `http://localhost:4000`. Copy `frontend\.env.example` to `frontend\.env` only when overriding the API base URL.
