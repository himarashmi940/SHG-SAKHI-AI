from __future__ import annotations

import asyncio
from dataclasses import replace
from uuid import uuid4

import pytest
import httpx
from fastapi.testclient import TestClient

from app.config import get_settings
from app.graph.workflow import run_agent_workflow, select_agent
from app.llm.provider import HuggingFaceProvider, ProviderNotConfiguredError
from app.main import app
from app.schemas.requests import AgentKind
from app.schemas.responses import (
    BackendMemberResponse,
    BackendOrderResponse,
    BackendWorkTaskResponse,
)
from app.agents.work_allocation_agent import allocate_order_quantity
from app.security.authentication import get_verified_identity
from app.security.identity import VerifiedIdentity
from app.tools.backend_client import BackendAuthenticationError, BackendClient

leader_identity = VerifiedIdentity(
    user_id="verified-user-reference",
    role="leader",
    shg_id="verified-shg-reference",
)


def test_health_endpoint_and_startup_without_model_credentials() -> None:
    response = TestClient(app).get("/health", headers={"Origin": get_settings().frontend_origin})
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": get_settings().service_name}
    assert response.headers["access-control-allow-origin"] == get_settings().frontend_origin


def test_agent_requests_require_backend_verified_identity() -> None:
    response = TestClient(app).post(
        "/api/v1/agents/order_management/run",
        headers={"Origin": get_settings().frontend_origin},
        json={
            "agent": "order_management",
            "payload": {"customer_requirements": "Requirements supplied for schema validation"},
        },
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "AUTHENTICATION_REQUIRED"


def test_backend_client_verifies_identity_with_backend_session_cookie() -> None:
    def backend_response(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/auth/me"
        assert request.headers["cookie"] == "shg_session=backend-session-cookie"
        return httpx.Response(
            200,
            json={
                "user": {
                    "id": "backend-user-id",
                    "role": "leader",
                    "shgId": "backend-shg-id",
                }
            },
        )

    client = BackendClient(
        settings=get_settings(),
        transport=httpx.MockTransport(backend_response),
    )
    identity = asyncio.run(client.verify_session("backend-session-cookie"))
    assert identity == leader_identity.model_copy(
        update={"user_id": "backend-user-id", "shg_id": "backend-shg-id"}
    )


def test_backend_client_rejects_invalid_session() -> None:
    client = BackendClient(
        settings=get_settings(),
        transport=httpx.MockTransport(lambda request: httpx.Response(401)),
    )
    with pytest.raises(BackendAuthenticationError):
        asyncio.run(client.verify_session("invalid-session"))


@pytest.mark.parametrize(
    ("path_agent", "body"),
    [
        ("order_management", {"agent": "unknown_agent", "payload": {}}),
        ("order_management", {"agent": "order_management", "payload": {}}),
        (
            "order_management",
            {
                "agent": "order_management",
                "payload": {"customer_requirements": "Valid text"},
                "shg_id": "untrusted-tenant-value",
            },
        ),
    ],
)
def test_invalid_agent_requests_are_rejected(path_agent: str, body: dict) -> None:
    def verified_leader() -> VerifiedIdentity:
        return leader_identity

    app.dependency_overrides[get_verified_identity] = verified_leader
    try:
        response = TestClient(app).post(
            f"/api/v1/agents/{path_agent}/run",
            headers={"Origin": get_settings().frontend_origin},
            json=body,
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "untrusted-tenant-value" not in response.text


@pytest.mark.parametrize(
    ("agent", "payload"),
    [
        (
            "payment_settlement",
            {
                "workflow": "customer_receivable",
                "order_id": "aaaaaaaaaaaaaaaaaaaaaaaa",
                "invoice_reference": "INV-001",
                "amount_due_minor": 10000,
                "currency": "INR",
            },
        ),
    ],
)
def test_workflow_routes_only_to_requested_agent(agent: str, payload: dict) -> None:
    agent_kind = AgentKind(agent)
    state = asyncio.run(
        run_agent_workflow(
            agent=agent_kind,
            payload=payload,
            identity=leader_identity,
            trace_id=uuid4(),
        )
    )
    assert select_agent({"agent": agent_kind}) == agent
    assert state["agent"] == agent_kind
    assert state["execution_status"] == "clarification_required"
    assert state["operation_performed"] is False
    assert "accepted order" in state["agent_output"]["missing_information"]


def test_routed_agent_does_not_claim_success_or_perform_business_actions() -> None:
    def verified_leader() -> VerifiedIdentity:
        return leader_identity

    app.dependency_overrides[get_verified_identity] = verified_leader
    try:
        response = TestClient(app).post(
            "/api/v1/agents/work_allocation/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "work_allocation",
                "payload": {
                    "work_items": [{"work_item_id": "work-1", "estimated_hours": 3}],
                    "members": [{"member_reference": "member-1", "available_hours": 4, "current_workload_hours": 1}],
                },
            },
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)

    assert response.status_code == 200
    assert response.json()["execution_status"] == "clarification_required"
    assert response.json()["operation_performed"] is False
    assert response.json()["tasks_created"] is False
    assert response.json()["trace_id"]


def test_legacy_payment_request_shape_is_rejected() -> None:
    app.dependency_overrides[get_verified_identity] = lambda: leader_identity
    try:
        response = TestClient(app).post(
            "/api/v1/agents/payment_settlement/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "payment_settlement",
                "payload": {
                    "settlement_reference": "settlement-1",
                    "member_earnings": [{"member_reference": "member-1", "amount_minor": 100, "currency": "INR"}],
                    "payment_status": "pending",
                },
            },
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_agent_path_and_body_must_select_same_agent() -> None:
    app.dependency_overrides[get_verified_identity] = lambda: leader_identity
    try:
        response = TestClient(app).post(
            "/api/v1/agents/order_management/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "cost_pricing",
                "payload": {
                    "materials": [{
                        "item": "Input",
                        "unit": "piece",
                        "quantity": "1",
                        "unit_cost_minor": 1,
                    }],
                    "labour": [{"description": "Work", "hours": "1", "hourly_rate_minor": 0}],
                    "overheads": [{"description": "No overhead", "cost_minor": 0}],
                    "quantity": 1,
                    "desired_profit_margin_percent": "0",
                    "currency": "INR",
                },
            },
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "AGENT_MISMATCH"


def test_member_cannot_invoke_leader_agent_workflow() -> None:
    def verified_member() -> VerifiedIdentity:
        return VerifiedIdentity(
            user_id="verified-member-reference",
            role="member",
            shg_id="verified-shg-reference",
        )

    app.dependency_overrides[get_verified_identity] = verified_member
    try:
        response = TestClient(app).post(
            "/api/v1/agents/payment_settlement/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "payment_settlement",
                "payload": {
                    "workflow": "customer_receivable",
                    "order_id": "aaaaaaaaaaaaaaaaaaaaaaaa",
                    "invoice_reference": "INV-001",
                    "amount_due_minor": 10000,
                    "currency": "INR",
                },
            },
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ROLE_NOT_ALLOWED"


def test_agent_endpoint_rejects_untrusted_origin() -> None:
    app.dependency_overrides[get_verified_identity] = lambda: leader_identity
    try:
        response = TestClient(app).post(
            "/api/v1/agents/order_management/run",
            headers={"Origin": "https://untrusted.example"},
            json={
                "agent": "order_management",
                "payload": {"customer_requirements": "Requirements supplied for validation"},
            },
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ORIGIN_NOT_ALLOWED"


def test_provider_imports_without_credentials_and_fails_only_on_generation() -> None:
    settings = replace(
        get_settings(),
        huggingface_model=None,
        huggingface_api_token=None,
    )
    provider = HuggingFaceProvider(settings=settings)
    with pytest.raises(ProviderNotConfiguredError):
        asyncio.run(provider.generate("This must not call a provider."))


def test_work_allocation_split_is_deterministic_and_never_exceeds_quantity() -> None:
    order = BackendOrderResponse(
        id="aaaaaaaaaaaaaaaaaaaaaaaa",
        orderNumber="WORK-1",
        product="Woven baskets",
        quantity=5,
        deadline=None,
        status="accepted",
        assignedMemberIds=[],
        createdAt="2026-01-01T00:00:00Z",
        updatedAt="2026-01-01T00:00:00Z",
    )
    members = [
        BackendMemberResponse(
            id="bbbbbbbbbbbbbbbbbbbbbbbb",
            name="Zoya",
            email="zoya@example.test",
            phone="",
            joinedAt="2026-01-01T00:00:00Z",
        ),
        BackendMemberResponse(
            id="cccccccccccccccccccccccc",
            name="Asha",
            email="asha@example.test",
            phone="",
            joinedAt="2026-01-01T00:00:00Z",
        ),
    ]

    allocations, unallocated, issues = allocate_order_quantity(
        order=order,
        members=members,
        existing_tasks=[],
    )
    assert issues == []
    assert unallocated == 0
    assert [(member.name, quantity) for member, quantity in allocations] == [
        ("Asha", 3),
        ("Zoya", 2),
    ]
    assert sum(quantity for _, quantity in allocations) == order.quantity


def test_work_allocation_missing_members_requires_clarification() -> None:
    order = BackendOrderResponse(
        id="aaaaaaaaaaaaaaaaaaaaaaaa",
        orderNumber="WORK-2",
        product="Woven mats",
        quantity=3,
        deadline=None,
        status="accepted",
        assignedMemberIds=[],
        createdAt="2026-01-01T00:00:00Z",
        updatedAt="2026-01-01T00:00:00Z",
    )
    allocations, _, issues = allocate_order_quantity(
        order=order,
        members=[],
        existing_tasks=[],
    )
    assert allocations == []
    assert issues


def test_work_member_cannot_approve_work_allocation() -> None:
    def verified_member() -> VerifiedIdentity:
        return VerifiedIdentity(
            user_id="verified-member-reference",
            role="member",
            shg_id="verified-shg-reference",
        )

    app.dependency_overrides[get_verified_identity] = verified_member
    try:
        response = TestClient(app).post(
            "/api/v1/agents/work_allocation/proposals/aaaaaaaaaaaaaaaaaaaaaaaa/approve",
            headers={"Origin": get_settings().frontend_origin},
            json={},
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ROLE_NOT_ALLOWED"
