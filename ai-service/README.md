# SHG SAKHI AI Service

Python 3.12 FastAPI service for SHG business-agent workflows. The Order Management Agent uses configured OpenAI-compatible inference and the authenticated Node backend. The AI service never connects directly to MongoDB, seeds data, or calls an LLM on startup.

## Status

### Implemented

- FastAPI application factory, health endpoint, structured validation/error responses, and logging that avoids request bodies and credentials.
- Credentialed CORS restricted to the configured frontend origin.
- Exact `Origin` checks on agent POST endpoints, in addition to CORS.
- Pydantic request contracts for order requirements, work allocation, cost/pricing, quality findings, and payment settlement.
- A LangGraph state graph that routes each request to exactly one of the five specialist agents.
- Order Management Agent extraction from conversational requirements with strict structured-output validation, exact evidence checks, clarification for missing/ambiguous product, quantity, or deadline, and backend-generated order IDs when the customer supplies no order number.
- Session identity is obtained only by forwarding the existing HttpOnly `shg_session` cookie to the main Node API's `GET /api/auth/me`. User IDs, roles, and SHG scope in request bodies/headers are not accepted as authorization.
- Configurable OpenAI-compatible model inference; no network request occurs at startup, remote credentials are required, and malformed/time-out responses do not become proposals.
- Persistent proposal creation, explicit leader approval, safe uncertain-outcome reconciliation, and typed authenticated order/proposal reads through the Node API.
- Payment & Settlement Agent validates actual leader-entered invoice amounts and member-proposed settlement amounts, checks task and approved inspection evidence, and delegates persistence and decisions to the Node API. It performs no LLM financial arithmetic and does not infer a payout formula.
- Backend HTTP client uses a fixed endpoint allowlist, forwards the session cookie only to the configured backend host, disables redirects, and validates response shapes.

### Not implemented

- The Payment & Settlement Agent does not determine member pay rates or calculate payout amounts; the leader supplies the proposed amount and supporting basis.
- Payment record creation records leader-reported actual payments and evidence; it does not initiate a bank, UPI, or payment-gateway transfer.
- Platform administrator workflow and service-to-service credential scheme.

## Architecture

`app/api/routes` defines HTTP contracts. `app/security` delegates identity verification to the main backend. `app/graph` owns shared typed workflow state and the conditional router. `app/agents` contains five specialist interfaces and their request/output contracts. `app/tools/backend_client.py` is the integration boundary for authenticated backend access. `app/llm/provider.py` abstracts OpenAI-compatible inference. The `app/tools` package is a future MCP integration boundary only; no fake tools are registered.

Order Management routing is:

```text
POST /api/v1/agents/{agent_name}/run
       -> validate discriminated Pydantic request
       -> verify backend session and derive role/SHG scope
       -> route to the order node in LangGraph
       -> call configured model and validate grounded order fields
       -> Node API reserves an ObjectId and persists a pending proposal (no order created)

POST /api/v1/agents/order_management/proposals/{proposal_id}/approve
       -> require verified leader and explicit POST action
       -> Node API checks proposal owner, SHG, expiry and state
       -> Node API creates one order using the reserved ObjectId and atomically/recoverably marks proposal consumed

GET /api/v1/agents/order_management/proposals/{proposal_id}
       -> reconcile pending/approving/expired state or confirm the persisted order
```

The authenticated cookie is forwarded only to fixed paths on the configured backend host. The AI service trusts the backend response and rejects unavailable or malformed identity verification. The SHG ID supplied by the backend is never taken from caller input or sent to the model. The raw cookie is not included in LangGraph state or proposal records; verified identity is internal workflow context and is not sent to the model or stored in proposal records. Order proposals and their consumed state are persisted in the Node backend's MongoDB, not an in-memory AI-service store. Backend communication and inference provider URLs require HTTPS except loopback development URLs. Deploy both services behind trusted TLS. Since the current backend cookie is host-only and scoped to `/api`, expose the AI API through the same browser-visible host/path or add a backend-mediated identity exchange before deploying AI on another hostname. Never expose this service directly to untrusted clients without the backend session-verification boundary.

## Setup

From the repository root in PowerShell:

```powershell
py -3.12 -m venv ai-service\.venv
ai-service\.venv\Scripts\Activate.ps1
python -m pip install -r ai-service\requirements.txt
Copy-Item ai-service\.env.example ai-service\.env
Set-Location ai-service
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

OpenAPI schema and Swagger UI are available at `/openapi.json` and `/docs` in development. Health is `GET /health`; agent routes are under `/api/v1`.

Run tests and syntax checks from the repository root:

```powershell
ai-service\.venv\Scripts\python.exe -m pytest ai-service\tests -q
ai-service\.venv\Scripts\python.exe -m compileall -q ai-service\app ai-service\tests
```

## Environment

Copy `.env.example` to `.env`. Environment values are loaded from this service directory. Order extraction sends a JSON schema to the provider's OpenAI-compatible `/chat/completions` endpoint. For local Ollama, set `HUGGINGFACE_MODEL=qwen2.5:1.5b` and `HUGGINGFACE_BASE_URL=http://localhost:11434/v1`; leave `HUGGINGFACE_API_TOKEN` unset. A token remains required for remote providers.

| Variable | Purpose | Default |
|---|---|---|
| `SERVICE_NAME` | Health response service label | `shg-sakhi-ai-service` |
| `FRONTEND_ORIGIN` | Exact browser origin allowed by CORS | `http://localhost:5173` |
| `BACKEND_API_BASE_URL` | Existing Node API origin | `http://localhost:4000` |
| `BACKEND_SESSION_COOKIE_NAME` | Existing backend session cookie name | `shg_session` |
| `BACKEND_TIMEOUT_SECONDS` | Backend identity request timeout | `3` |
| `HUGGINGFACE_MODEL` | OpenAI-compatible model ID; required for order proposals | unset |
| `HUGGINGFACE_API_TOKEN` | Private credential for remote providers; not required for loopback providers | unset |
| `HUGGINGFACE_BASE_URL` | OpenAI-compatible inference API base | `https://router.huggingface.co/v1` |
| `HUGGINGFACE_TIMEOUT_SECONDS` | Model request timeout | `30` |

No values in `.env.example` are production credentials. Do not commit `.env` or log tokens/cookies.

## API contract

`POST /api/v1/agents/{agent_name}/run` requires the existing HttpOnly backend session cookie, the exact configured `Origin`, and a matching discriminated request body. Supported path/body agent identifiers are:

- `order_management`
- `work_allocation`
- `cost_pricing`
- `quality_monitoring`
- `payment_settlement`

Invalid bodies return HTTP 422 with `error.code=VALIDATION_ERROR`; unknown request fields (including caller-provided `shg_id`) are rejected. Missing/invalid sessions return 401, unverified backend identity returns 503, and a member attempting a leader-only workflow gets 403. Payment requests use `customer_receivable` or `member_settlement`; the agent returns clarification when required order, member, work, or approved-quality evidence is unavailable. Successful invoice and proposal creation persists through the Node API. Payment route contracts include receipt recording, settlement retrieval, approval, rejection, and actual settlement payment recording; approval never implies a transfer. Payment amounts are leader-entered and validated by the Node API, not calculated by an LLM. The Order Management Agent may return `clarification_required`, `invalid_request`, or `awaiting_approval`; only the last has a backend-persisted proposal ID and still has `order_created: false`. The health route does not require backend or model credentials.

## Tests

`pytest` uses FastAPI's in-process test client, isolated HTTP mocks, and mocked model outputs. It does not create real customer records, contact the main backend, connect to MongoDB, or call a model provider.
