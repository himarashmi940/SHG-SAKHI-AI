from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app.agents.cost_pricing_agent import calculate_costing, run_cost_pricing_agent
from app.config import get_settings
from app.main import app
from app.schemas.requests import AgentKind, CostPricingInput
from app.schemas.responses import CostPricingProposalData, CostPricingProposalHistoryResponse
from app.security.authentication import get_verified_identity
from app.security.identity import VerifiedIdentity
from app.tools.backend_client import BackendClient, get_backend_client

ORDER_ID = "64f000000000000000000001"
PROPOSAL_ID = "64f000000000000000000002"
leader = VerifiedIdentity(user_id="leader-id", role="leader", shg_id="tenant-id")


def valid_payload(**overrides):
    payload = {
        "order_id": ORDER_ID,
        "quantity": 3,
        "materials": [{
            "item": "Wool",
            "unit": "kg",
            "quantity": "1.5",
            "unit_cost_minor": 100,
        }],
        "labour": [{
            "description": "Weaving",
            "hours": "2",
            "hourly_rate_minor": 50,
        }],
        "overheads": [{"description": "Packaging", "cost_minor": 25}],
        "desired_profit_margin_percent": "20.00",
        "currency": "INR",
    }
    payload.update(overrides)
    return payload


def test_cost_calculation_uses_decimal_and_rounds_half_up_to_paise() -> None:
    proposal = calculate_costing(CostPricingInput.model_validate(valid_payload()))

    assert proposal["calculations"] == {
        "material_cost_minor": 150,
        "labour_cost_minor": 100,
        "overhead_cost_minor": 25,
        "total_production_cost_minor": 275,
        "cost_per_unit_minor": 92,
        "suggested_selling_price_per_unit_minor": 110,
        "expected_total_revenue_minor": 330,
        "expected_profit_minor": 55,
        "profit_margin_percent": "16.67",
        "rounding_rule": "INR amounts use paise; line costs and per-unit selling prices are rounded half-up to the nearest paise.",
    }
    assert proposal["materials"][0]["line_cost_minor"] == 150
    assert proposal["formulas"]


def test_fractional_line_cost_rounds_half_up_and_zero_revenue_has_no_margin() -> None:
    half_paise = valid_payload(
        quantity=1,
        materials=[{"item": "Thread", "unit": "m", "quantity": "0.5", "unit_cost_minor": 1}],
        labour=[{"description": "Work", "hours": "1", "hourly_rate_minor": 0}],
        overheads=[{"description": "None", "cost_minor": 0}],
        desired_profit_margin_percent="0",
    )
    rounded = calculate_costing(CostPricingInput.model_validate(half_paise))
    assert rounded["calculations"]["material_cost_minor"] == 1

    zero_cost = valid_payload(
        quantity=5,
        materials=[{"item": "Sample", "unit": "piece", "quantity": "1", "unit_cost_minor": 0}],
        labour=[{"description": "Work", "hours": "1", "hourly_rate_minor": 0}],
        overheads=[{"description": "None", "cost_minor": 0}],
        desired_profit_margin_percent="0",
    )
    zero_result = calculate_costing(CostPricingInput.model_validate(zero_cost))
    assert zero_result["calculations"]["expected_total_revenue_minor"] == 0
    assert zero_result["calculations"]["profit_margin_percent"] is None


def test_cost_agent_requests_clarification_for_missing_costs() -> None:
    payload = valid_payload(materials=[], labour=[], overheads=[], desired_profit_margin_percent=None)
    result = asyncio.run(run_cost_pricing_agent({
        "agent": AgentKind.COST_PRICING,
        "payload": payload,
        "identity": leader,
        "trace_id": uuid4(),
    }))

    assert result["execution_status"] == "clarification_required"
    assert "at least one material line" in result["agent_output"]["missing_information"]
    assert "at least one labour line" in result["agent_output"]["missing_information"]
    assert result["operation_performed"] is False


def test_cost_agent_rejects_negative_non_finite_and_zero_quantity_values() -> None:
    base_state = {
        "agent": AgentKind.COST_PRICING,
        "identity": leader,
        "trace_id": uuid4(),
    }
    invalid_payloads = [
        valid_payload(quantity=0),
        valid_payload(materials=[{"item": "Wool", "unit": "kg", "quantity": "-1", "unit_cost_minor": 2}]),
        valid_payload(materials=[{"item": "Wool", "unit": "kg", "quantity": "NaN", "unit_cost_minor": 2}]),
        valid_payload(labour=[{"description": "Weaving", "hours": "Infinity", "hourly_rate_minor": 2}]),
        valid_payload(overheads=[{"description": "Packaging", "cost_minor": -1}]),
    ]
    for payload in invalid_payloads:
        result = asyncio.run(run_cost_pricing_agent({**base_state, "payload": payload}))
        assert result["execution_status"] == "invalid_request"
        assert result["operation_performed"] is False


def test_backend_client_lists_costing_proposals_with_order_filter() -> None:
    requested_order_ids = []

    def respond(request):
        requested_order_ids.append(dict(request.url.params))
        return httpx.Response(200, json={
            "proposals": [],
            "pagination": {"page": 2, "limit": 25, "hasMore": True},
        })

    backend = BackendClient(
        settings=get_settings(),
        transport=httpx.MockTransport(respond),
    )
    proposals = asyncio.run(
        backend.list_cost_pricing_proposals(
            "test-session",
            order_id=ORDER_ID,
            page=2,
            limit=25,
        )
    )

    assert isinstance(proposals, CostPricingProposalHistoryResponse)
    assert proposals.proposals == []
    assert proposals.pagination.has_more is True
    assert requested_order_ids == [{"page": "2", "limit": "25", "orderId": ORDER_ID}]


class FakeBackend:
    def __init__(self):
        self.created = []
        self.approved = []
        self.rejected = []
        self.list_calls = []
        self.get_calls = 0
        self.proposals = {}

    async def get_order(self, session_cookie, order_id):
        assert session_cookie == "test-session"
        assert order_id == ORDER_ID
        self.get_calls += 1
        return type("Order", (), {"id": ORDER_ID, "quantity": 3})()

    async def create_cost_pricing_proposal(self, session_cookie, *, trace_id, proposal):
        assert session_cookie == "test-session"
        self.created.append((trace_id, proposal))
        now = datetime.now(timezone.utc)
        record = {
            "id": PROPOSAL_ID,
            "traceId": trace_id,
            "state": "pending",
            "orderId": ORDER_ID,
            "orderNumber": "REAL-ORDER",
            "product": "Woven basket",
            "quantity": proposal["quantity"],
            "currency": proposal["currency"],
            "materials": [{
                "item": line["item"],
                "unit": line["unit"],
                "quantity": line["quantity"],
                "unitCostMinor": line["unit_cost_minor"],
                "lineCostMinor": line["line_cost_minor"],
            } for line in proposal["materials"]],
            "labour": [{
                "description": line["description"],
                "hours": line["hours"],
                "hourlyRateMinor": line["hourly_rate_minor"],
                "lineCostMinor": line["line_cost_minor"],
            } for line in proposal["labour"]],
            "overheads": [{
                "description": line["description"],
                "costMinor": line["cost_minor"],
            } for line in proposal["overheads"]],
            "desiredProfitMarginPercent": proposal["desired_profit_margin_percent"],
            "calculations": {
                "materialCostMinor": proposal["calculations"]["material_cost_minor"],
                "labourCostMinor": proposal["calculations"]["labour_cost_minor"],
                "overheadCostMinor": proposal["calculations"]["overhead_cost_minor"],
                "totalProductionCostMinor": proposal["calculations"]["total_production_cost_minor"],
                "costPerUnitMinor": proposal["calculations"]["cost_per_unit_minor"],
                "suggestedSellingPricePerUnitMinor": proposal["calculations"]["suggested_selling_price_per_unit_minor"],
                "expectedTotalRevenueMinor": proposal["calculations"]["expected_total_revenue_minor"],
                "expectedProfitMinor": proposal["calculations"]["expected_profit_minor"],
                "profitMarginPercent": proposal["calculations"]["profit_margin_percent"],
                "roundingRule": proposal["calculations"]["rounding_rule"],
            },
            "formulas": proposal["formulas"],
            "expiresAt": now + timedelta(minutes=15),
            "createdAt": now,
            "auditHistory": [{"action": "created", "actorId": "leader-id", "timestamp": now}],
        }
        self.proposals[PROPOSAL_ID] = record
        return CostPricingProposalData.model_validate(record)

    async def get_cost_pricing_proposal(self, session_cookie, proposal_id):
        assert session_cookie == "test-session"
        return CostPricingProposalData.model_validate(self.proposals[proposal_id])

    async def list_cost_pricing_proposals(self, session_cookie, *, order_id=None, page=1, limit=50):
        assert session_cookie == "test-session"
        self.list_calls.append((order_id, page, limit))
        proposals = [
            {
                "id": proposal["id"],
                "orderId": proposal["orderId"],
                "orderNumber": proposal["orderNumber"],
                "product": proposal["product"],
                "quantity": proposal["quantity"],
                "state": proposal["state"],
                "createdAt": proposal["createdAt"],
            }
            for proposal in self.proposals.values()
            if order_id is None or proposal["orderId"] == order_id
        ]
        return CostPricingProposalHistoryResponse.model_validate({
            "proposals": proposals,
            "pagination": {"page": page, "limit": limit, "hasMore": False},
        })

    async def approve_cost_pricing_proposal(self, session_cookie, proposal_id):
        assert session_cookie == "test-session"
        self.approved.append(proposal_id)
        proposal = self.proposals[proposal_id]
        proposal["state"] = "approved"
        proposal["approvedAt"] = datetime.now(timezone.utc)
        proposal["approvedBy"] = "leader-id"
        proposal["auditHistory"].append({
            "action": "approved",
            "actorId": "leader-id",
            "timestamp": proposal["approvedAt"],
        })
        return CostPricingProposalData.model_validate(proposal)

    async def reject_cost_pricing_proposal(self, session_cookie, proposal_id, *, reason=None):
        assert session_cookie == "test-session"
        self.rejected.append(proposal_id)
        proposal = self.proposals[proposal_id]
        proposal["state"] = "rejected"
        proposal["rejectedAt"] = datetime.now(timezone.utc)
        proposal["rejectedBy"] = "leader-id"
        proposal["rejectionReason"] = reason
        proposal["auditHistory"].append({
            "action": "rejected",
            "actorId": "leader-id",
            "timestamp": proposal["rejectedAt"],
            "reason": reason,
        })
        return CostPricingProposalData.model_validate(proposal)


def _client(backend, identity=leader):
    app.dependency_overrides[get_verified_identity] = lambda: identity
    app.dependency_overrides[get_backend_client] = lambda: backend
    client = TestClient(app)
    client.cookies.set(get_settings().backend_session_cookie_name, "test-session")
    return client


def test_api_creates_pending_proposal_without_approval_or_order_mutation() -> None:
    backend = FakeBackend()
    client = _client(backend)
    try:
        response = client.post(
            "/api/v1/agents/cost_pricing/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "cost_pricing",
                "trace_id": str(uuid4()),
                "payload": {key: value for key, value in valid_payload().items() if key != "quantity"},
            },
    )
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json()["execution_status"] == "awaiting_approval"
    assert response.json()["operation_performed"] is False
    assert response.json()["proposal"]["state"] == "pending"
    assert backend.get_calls == 1
    assert len(backend.created) == 1
    assert backend.approved == []
    assert backend.rejected == []


def test_api_requires_explicit_approval_and_records_approval_decision() -> None:
    backend = FakeBackend()
    client = _client(backend)
    try:
        prepared = client.post(
            "/api/v1/agents/cost_pricing/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "cost_pricing",
                "trace_id": str(uuid4()),
                "payload": {key: value for key, value in valid_payload().items() if key != "quantity"},
            },
        )
        proposal_id = prepared.json()["proposal_id"]
        approval = client.post(
            f"/api/v1/agents/cost_pricing/proposals/{proposal_id}/approve",
            headers={"Origin": get_settings().frontend_origin},
            json={},
        )
    finally:
        app.dependency_overrides.clear()

    assert prepared.status_code == 200
    assert prepared.json()["execution_status"] == "awaiting_approval"
    assert approval.status_code == 200
    assert approval.json()["execution_status"] == "approved"
    assert approval.json()["proposal"]["state"] == "approved"
    assert backend.approved == [proposal_id]


def test_api_lists_costing_history_and_filters_by_order_id() -> None:
    backend = FakeBackend()
    client = _client(backend)
    try:
        prepared = client.post(
            "/api/v1/agents/cost_pricing/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "cost_pricing",
                "trace_id": str(uuid4()),
                "payload": {key: value for key, value in valid_payload().items() if key != "quantity"},
            },
        )
        history = client.get("/api/v1/agents/cost_pricing/proposals")
        filtered = client.get(f"/api/v1/agents/cost_pricing/proposals?order_id={ORDER_ID}")
        invalid_filter = client.get("/api/v1/agents/cost_pricing/proposals?order_id=invalid")
    finally:
        app.dependency_overrides.clear()

    assert prepared.status_code == 200
    assert history.status_code == 200
    assert [proposal["id"] for proposal in history.json()["proposals"]] == [PROPOSAL_ID]
    assert history.json()["pagination"]["hasMore"] is False
    assert [proposal["id"] for proposal in filtered.json()["proposals"]] == [PROPOSAL_ID]
    assert backend.list_calls == [(None, 1, 50), (ORDER_ID, 1, 50)]
    assert invalid_filter.status_code == 422


def test_member_cannot_prepare_costing_proposals() -> None:
    backend = FakeBackend()
    member = VerifiedIdentity(user_id="member-id", role="member", shg_id="tenant-id")
    client = _client(backend, member)
    try:
        response = client.post(
            "/api/v1/agents/cost_pricing/run",
            headers={"Origin": get_settings().frontend_origin},
            json={"agent": "cost_pricing", "payload": valid_payload()},
        )
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 403
    assert backend.get_calls == 0
    assert backend.created == []
