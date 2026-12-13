# SHG SAKHI AI frontend

React, Vite, Tailwind CSS v4, and React Router frontend for the SHG SAKHI AI workspace.

## Run locally

From the repository root, start the Node backend and Vite frontend in separate terminals:

```powershell
npm --prefix backend run dev
npm --prefix frontend run dev
```

The Vite development server proxies `/api` to the Node backend at `http://localhost:4000`. The authenticated session cookie remains HttpOnly and is sent by the shared API utility using browser credentials.

For AI-assisted order, costing, quality, and payment workflows, also start the AI service at `http://localhost:8000` as described in `../ai-service/README.md`. Vite routes `/api/v1` to that service while `/api` business endpoints continue to reach Node. Hugging Face model credentials are only needed for workflows that explicitly use model inference; Payment & Settlement uses deterministic validation and leader-entered financial amounts. Payment recording is an explicit action and does not trigger a transfer.

The leader workspace includes the Payment & Settlement page and a Reports Dashboard. Customer invoices and member settlement proposals are read from the authenticated Node API; reports use saved tenant records. Members see only their own settlement history on the member dashboard.

In production, configure the reverse proxy to expose the AI service at the same browser-visible host under `/api/v1` and route `/api` to Node. The backend session cookie is host-only and scoped to `/api`; do not expose it to JavaScript or forward it to a different host.

## Verification

```powershell
npm --prefix frontend run build
npm --prefix frontend run lint
```

The frontend package does not currently define a test runner.
