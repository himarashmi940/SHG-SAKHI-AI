from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from fastapi.testclient import TestClient

from app.agents.payment_agent import run_payment_settlement_agent
from app.config import get_settings
from app.main import app
from app.schemas.requests import PaymentSettlementInput
from app.schemas.responses import (
    CustomerReceivableData,
    MemberSettlementProposalData,
    SettlementMemberData,
    SettlementPaymentData,
    SettlementQualityEvidence,
    SettlementWorkEvidence,
)
from app.security.authentication import get_verified_identity
from app.security.identity import VerifiedIdentity
from app.tools.backend_client import get_backend_client

ORDER_ID = "aaaaaaaaaaaaaaaaaaaaaaaa"
MEMBER_ID = "bbbbbbbbbbbbbbbbbbbbbbbb"
TASK_ID = "cccccccccccccccccccccccc"


def payment_state(payload: dict, backend_context: dict | None = None) -> dict:
    return {
        "payload": payload,
        "backend_context": backend_context,
    }


def test_invoice_requires_verified_accepted_order_context() -> None:
    request = PaymentSettlementInput.model_validate({
        "workflow": "customer_receivable",
        "order_id": ORDER_ID,
        "invoice_reference": "INV-001",
        "amount_due_minor": 12500,
        "currency": "INR",
    })
    result = asyncio.run(run_payment_settlement_agent(payment_state(request.model_dump(mode="json"))))
    assert result["execution_status"] == "clarification_required"
    assert result["operation_performed"] is False
    assert "accepted order" in result["agent_output"]["missing_information"]


def test_invoice_uses_leader_entered_amount_without_recalculating() -> None:
    request = PaymentSettlementInput.model_validate({
        "workflow": "customer_receivable",
        "order_id": ORDER_ID,
        "invoice_reference": "INV-002",
        "amount_due_minor": 12345,
        "currency": "INR",
    })
    result = asyncio.run(run_payment_settlement_agent(payment_state(
        request.model_dump(mode="json"),
        {"order": {"id": ORDER_ID, "status": "accepted"}},
    )))
    assert result["execution_status"] == "customer_receivable_ready"
    assert result["agent_output"]["receivable"]["amount_due_minor"] == 12345
    assert result["operation_performed"] is False


def test_member_proposal_requires_approved_task_linked_quality_evidence() -> None:
    request = PaymentSettlementInput.model_validate({
        "workflow": "member_settlement",
        "member_id": MEMBER_ID,
        "proposed_amount_minor": 9876,
        "basis_description": "Leader-entered recorded agreement amount.",
        "completed_task_ids": [TASK_ID],
    })
    context = {
        "members": [{"id": MEMBER_ID}],
        "tasks": [{
            "id": TASK_ID,
            "status": "completed",
            "progress": 100,
            "assigned_to": {"id": MEMBER_ID},
            "quality_rework_proposal_id": None,
        }],
        "inspections": [{
            "state": "approved",
            "accepted_quantity": 4,
            "work_task_id": TASK_ID,
        }],
    }
    result = asyncio.run(run_payment_settlement_agent(payment_state(request.model_dump(mode="json"), context)))
    assert result["execution_status"] == "proposal_ready"
    assert result["agent_output"]["proposal"]["proposed_amount_minor"] == 9876
    assert result["operation_performed"] is False


def test_member_proposal_clarifies_missing_quality_evidence() -> None:
    request = PaymentSettlementInput.model_validate({
        "workflow": "member_settlement",
        "member_id": MEMBER_ID,
        "proposed_amount_minor": 1000,
        "basis_description": "Leader-entered basis.",
        "completed_task_ids": [TASK_ID],
    })
    context = {
        "members": [{"id": MEMBER_ID}],
        "tasks": [{
            "id": TASK_ID,
            "status": "completed",
            "progress": 100,
            "assigned_to": {"id": MEMBER_ID},
            "quality_rework_proposal_id": None,
        }],
        "inspections": [],
    }
    result = asyncio.run(run_payment_settlement_agent(payment_state(request.model_dump(mode="json"), context)))
    assert result["execution_status"] == "clarification_required"
    assert "approved task-level quality evidence" in result["agent_output"]["missing_information"]


def test_payment_schema_rejects_missing_invoice_amount_and_legacy_fields() -> None:
    with pytest.raises(ValidationError):
        PaymentSettlementInput.model_validate({
            "workflow": "customer_receivable",
            "order_id": ORDER_ID,
            "invoice_reference": "INV-003",
        })
    with pytest.raises(ValidationError):
        PaymentSettlementInput.model_validate({
            "workflow": "customer_receivable",
            "settlement_reference": "legacy-contract",
        })


class PaymentBackendStub:
    def __init__(self, *, inspections: list | None = None) -> None:
        self.inspections = inspections or []
        self.receivable_created = False
        self.settlement_created = False
        self.proposal = None

    async def get_order(self, session_cookie: str, order_id: str) -> SimpleNamespace:
        assert session_cookie == "verified-backend-session"
        assert order_id == ORDER_ID
        return SimpleNamespace(id=ORDER_ID, status="accepted")

    async def create_customer_receivable(self, session_cookie: str, *, trace_id, receivable: dict) -> CustomerReceivableData:
        assert session_cookie == "verified-backend-session"
        self.receivable_created = True
        now = datetime.now(timezone.utc)
        return CustomerReceivableData(
            id="dddddddddddddddddddddddd",
            trace_id=trace_id,
            order_id=receivable["order_id"],
            order_number="ORD-1",
            product="Woven basket",
            invoice_reference=receivable["invoice_reference"],
            currency="INR",
            amount_due_minor=receivable["amount_due_minor"],
            amount_received_minor=0,
            outstanding_minor=receivable["amount_due_minor"],
            state="pending",
            receipts=[],
            created_at=now,
            created_by="eeeeeeeeeeeeeeeeeeeeeeee",
            audit_history=[],
        )

    async def list_members(self, session_cookie: str) -> SimpleNamespace:
        assert session_cookie == "verified-backend-session"
        return SimpleNamespace(members=[SimpleNamespace(id=MEMBER_ID)])

    async def list_work_tasks(self, session_cookie: str) -> SimpleNamespace:
        assert session_cookie == "verified-backend-session"
        return SimpleNamespace(tasks=[SimpleNamespace(
            id=TASK_ID,
            order_id=ORDER_ID,
            quality_rework_proposal_id=None,
            status="completed",
            progress=100,
            assigned_to={"id": MEMBER_ID},
        )])

    async def list_quality_inspections(self, session_cookie: str, order_id: str) -> SimpleNamespace:
        assert session_cookie == "verified-backend-session"
        assert order_id == ORDER_ID
        return SimpleNamespace(inspections=self.inspections)

    async def create_member_settlement_proposal(self, session_cookie: str, *, trace_id, proposal: dict) -> MemberSettlementProposalData:
        assert session_cookie == "verified-backend-session"
        self.settlement_created = True
        now = datetime.now(timezone.utc)
        self.proposal = MemberSettlementProposalData(
            id="ffffffffffffffffffffffff",
            trace_id=trace_id,
            member=SettlementMemberData(id=MEMBER_ID, name="Member One"),
            proposed_amount_minor=proposal["proposed_amount_minor"],
            approved_amount_minor=None,
            settled_amount_minor=0,
            remaining_approved_minor=None,
            currency="INR",
            basis_description=proposal["basis_description"],
            rework_treatment=None,
            work_evidence=[SettlementWorkEvidence(
                task_id=TASK_ID,
                order_id=ORDER_ID,
                title="Assembly",
                quantity=4,
                is_rework=False,
            )],
            quality_evidence=[SettlementQualityEvidence(
                inspection_id="111111111111111111111111",
                task_id=TASK_ID,
                inspection_reference="QC-1",
                accepted_quantity=4,
                rejected_quantity=0,
            )],
            state="pending",
            expires_at=now,
            created_at=now,
            payments=[],
            audit_history=[],
        )
        return self.proposal

    async def get_member_settlement_proposal(self, session_cookie: str, proposal_id: str) -> MemberSettlementProposalData:
        assert session_cookie == "verified-backend-session"
        assert proposal_id == "ffffffffffffffffffffffff"
        return self.proposal

    async def approve_member_settlement_proposal(self, session_cookie: str, proposal_id: str) -> MemberSettlementProposalData:
        assert session_cookie == "verified-backend-session"
        assert proposal_id == "ffffffffffffffffffffffff"
        self.proposal = self.proposal.model_copy(update={
            "state": "approved",
            "approved_amount_minor": self.proposal.proposed_amount_minor,
            "remaining_approved_minor": self.proposal.proposed_amount_minor,
            "approved_at": datetime.now(timezone.utc),
        })
        return self.proposal

    async def reject_member_settlement_proposal(
        self,
        session_cookie: str,
        proposal_id: str,
        *,
        reason: str | None = None,
    ) -> MemberSettlementProposalData:
        assert session_cookie == "verified-backend-session"
        assert proposal_id == "ffffffffffffffffffffffff"
        self.proposal = self.proposal.model_copy(update={
            "state": "rejected",
            "rejection_reason": reason,
            "rejected_at": datetime.now(timezone.utc),
        })
        return self.proposal

    async def record_member_settlement_payment(
        self,
        session_cookie: str,
        proposal_id: str,
        *,
        trace_id,
        payment: dict,
    ) -> MemberSettlementProposalData:
        assert session_cookie == "verified-backend-session"
        assert proposal_id == "ffffffffffffffffffffffff"
        now = datetime.now(timezone.utc)
        amount = payment["amount_minor"]
        payment_record = SettlementPaymentData(
            trace_id=trace_id,
            amount_minor=amount,
            paid_at=payment["paid_at"],
            payment_method=payment["payment_method"],
            transaction_reference=payment.get("transaction_reference"),
            evidence_description=payment["evidence_description"],
            actor_id="eeeeeeeeeeeeeeeeeeeeeeee",
            recorded_at=now,
        )
        self.proposal = self.proposal.model_copy(update={
            "state": "partially_settled",
            "settled_amount_minor": amount,
            "remaining_approved_minor": self.proposal.approved_amount_minor - amount,
            "payments": [*self.proposal.payments, payment_record],
        })
        return self.proposal


def _call_payment_agent(backend: PaymentBackendStub, payload: dict):
    app.dependency_overrides[get_verified_identity] = lambda: VerifiedIdentity(
        user_id="verified-user",
        role="leader",
        shg_id="verified-shg",
    )
    app.dependency_overrides[get_backend_client] = lambda: backend
    try:
        client = TestClient(app)
        client.cookies.set(get_settings().backend_session_cookie_name, "verified-backend-session")
        return client.post(
            "/api/v1/agents/payment_settlement/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "payment_settlement",
                "trace_id": str(uuid4()),
                "payload": payload,
            },
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)
        app.dependency_overrides.pop(get_backend_client, None)


def _call_payment_operation(
    backend: PaymentBackendStub,
    method: str,
    path: str,
    body: dict | None = None,
):
    app.dependency_overrides[get_verified_identity] = lambda: VerifiedIdentity(
        user_id="verified-user",
        role="leader",
        shg_id="verified-shg",
    )
    app.dependency_overrides[get_backend_client] = lambda: backend
    try:
        client = TestClient(app)
        client.cookies.set(get_settings().backend_session_cookie_name, "verified-backend-session")
        return client.request(
            method,
            path,
            headers={"Origin": get_settings().frontend_origin},
            json=body,
        )
    finally:
        app.dependency_overrides.pop(get_verified_identity, None)
        app.dependency_overrides.pop(get_backend_client, None)


def test_authenticated_customer_invoice_workflow_persists_leader_amount() -> None:
    backend = PaymentBackendStub()
    response = _call_payment_agent(backend, {
        "workflow": "customer_receivable",
        "order_id": ORDER_ID,
        "invoice_reference": "INV-API-1",
        "amount_due_minor": 12345,
        "currency": "INR",
    })
    assert response.status_code == 200
    assert response.json()["execution_status"] == "customer_receivable_created"
    assert response.json()["receivable"]["amountDueMinor"] == 12345
    assert backend.receivable_created is True


def test_authenticated_settlement_workflow_checks_evidence_before_persisting() -> None:
    backend = PaymentBackendStub(inspections=[SimpleNamespace(
        id="111111111111111111111111",
        state="approved",
        work_task_id=TASK_ID,
        previous_inspection_id=None,
        accepted_quantity=4,
    )])
    response = _call_payment_agent(backend, {
        "workflow": "member_settlement",
        "member_id": MEMBER_ID,
        "proposed_amount_minor": 8400,
        "basis_description": "Leader-entered recorded agreement amount.",
        "completed_task_ids": [TASK_ID],
    })
    assert response.status_code == 200
    assert response.json()["execution_status"] == "awaiting_approval"
    assert response.json()["proposal"]["proposedAmountMinor"] == 8400
    assert response.json()["proposal"]["approvedAmountMinor"] is None
    assert backend.settlement_created is True


def test_settlement_without_approved_inspection_returns_clarification_without_saving() -> None:
    backend = PaymentBackendStub()
    response = _call_payment_agent(backend, {
        "workflow": "member_settlement",
        "member_id": MEMBER_ID,
        "proposed_amount_minor": 8400,
        "basis_description": "Leader-entered recorded agreement amount.",
        "completed_task_ids": [TASK_ID],
    })
    assert response.status_code == 200
    assert response.json()["execution_status"] == "clarification_required"
    assert response.json()["operation_performed"] is False
    assert backend.settlement_created is False


def test_settlement_retrieval_approval_rejection_and_payment_routes() -> None:
    inspection = SimpleNamespace(
        id="111111111111111111111111",
        state="approved",
        work_task_id=TASK_ID,
        previous_inspection_id=None,
        accepted_quantity=4,
    )
    proposal_backend = PaymentBackendStub(inspections=[inspection])
    _call_payment_agent(proposal_backend, {
        "workflow": "member_settlement",
        "member_id": MEMBER_ID,
        "proposed_amount_minor": 8400,
        "basis_description": "Leader-entered recorded agreement amount.",
        "completed_task_ids": [TASK_ID],
    })
    proposal_path = "/api/v1/agents/payment_settlement/proposals/ffffffffffffffffffffffff"

    retrieved = _call_payment_operation(proposal_backend, "GET", proposal_path)
    assert retrieved.status_code == 200
    assert retrieved.json()["execution_status"] == "awaiting_approval"

    approved = _call_payment_operation(proposal_backend, "POST", f"{proposal_path}/approve", {})
    assert approved.status_code == 200
    assert approved.json()["execution_status"] == "approved"
    assert approved.json()["proposal"]["approvedAmountMinor"] == 8400

    payment = _call_payment_operation(proposal_backend, "POST", f"{proposal_path}/payments", {
        "trace_id": str(uuid4()),
        "amount_minor": 2500,
        "paid_at": "2026-12-01",
        "payment_method": "upi",
        "transaction_reference": "UPI-SETTLEMENT-1",
        "evidence_description": "Leader checked the transaction confirmation.",
    })
    assert payment.status_code == 200
    assert payment.json()["execution_status"] == "partially_settled"
    assert payment.json()["proposal"]["settledAmountMinor"] == 2500
    assert payment.json()["proposal"]["remainingApprovedMinor"] == 5900

    rejected_backend = PaymentBackendStub(inspections=[inspection])
    _call_payment_agent(rejected_backend, {
        "workflow": "member_settlement",
        "member_id": MEMBER_ID,
        "proposed_amount_minor": 8400,
        "basis_description": "Leader-entered recorded agreement amount.",
        "completed_task_ids": [TASK_ID],
    })
    rejected = _call_payment_operation(rejected_backend, "POST", f"{proposal_path}/reject", {"reason": "Needs review."})
    assert rejected.status_code == 200
    assert rejected.json()["execution_status"] == "rejected"
