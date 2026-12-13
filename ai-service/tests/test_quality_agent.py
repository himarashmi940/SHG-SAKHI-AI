from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient

from app.agents.quality_agent import run_quality_monitoring_agent
from app.config import get_settings
from app.main import app
from app.schemas.requests import AgentKind
from app.schemas.responses import BackendWorkTaskListResponse, QualityInspectionData
from app.security.authentication import get_verified_identity
from app.security.identity import VerifiedIdentity
from app.tools.backend_client import get_backend_client

ORDER_ID = "64f000000000000000000001"
TASK_ID = "64f000000000000000000003"
INSPECTION_ID = "64f000000000000000000002"
leader = VerifiedIdentity(user_id="leader-id", role="leader", shg_id="tenant-id")


def valid_payload(**overrides):
    payload = {
        "order_id": ORDER_ID,
        "inspection_reference": "QC-BATCH-1",
        "inspected_quantity": 5,
        "accepted_quantity": 4,
        "rejected_quantity": 1,
        "defects": [{"category": "stitching_defect", "quantity": 1}],
        "notes": "Loose seam on one item.",
    }
    payload.update(overrides)
    return payload


def proposal_record(trace_id, inspection, *, state="pending"):
    now = datetime.now(timezone.utc)
    return {
        "id": INSPECTION_ID,
        "traceId": str(trace_id),
        "orderId": ORDER_ID,
        "workTaskId": inspection.get("workTaskId"),
        "previousInspectionId": inspection.get("previousInspectionId"),
        "inspectionReference": inspection["inspectionReference"],
        "inspectedQuantity": inspection["inspectedQuantity"],
        "acceptedQuantity": inspection["acceptedQuantity"],
        "rejectedQuantity": inspection["rejectedQuantity"],
        "defects": inspection["defects"],
        "notes": inspection["notes"],
        "inspectorId": "leader-id",
        "inspectionDate": now,
        "status": "pending_approval" if state == "pending" else (
            "rework_required" if inspection["rejectedQuantity"] else "passed"
        ),
        "state": state,
        "expiresAt": now + timedelta(minutes=15),
        "createdAt": now,
        "approvedAt": now if state == "approved" else None,
        "approvedBy": "leader-id" if state == "approved" else None,
        "rejectedAt": now if state == "rejected" else None,
        "rejectedBy": "leader-id" if state == "rejected" else None,
        "rejectionReason": None,
        "auditHistory": [{"action": "created", "actorId": "leader-id", "timestamp": now}],
        "reworkProposals": [],
    }


class FakeBackend:
    def __init__(self, *, tasks=True):
        self.get_order_calls = 0
        self.list_tasks_calls = 0
        self.created = []
        self.approved = []
        self.rejected = []
        self.proposals = {}
        self.tasks_enabled = tasks

    async def get_order(self, session_cookie, order_id):
        assert session_cookie == "test-session"
        assert order_id == ORDER_ID
        self.get_order_calls += 1
        return SimpleNamespace(id=ORDER_ID, quantity=5, status="quality_check")

    async def list_work_tasks(self, session_cookie):
        assert session_cookie == "test-session"
        self.list_tasks_calls += 1
        tasks = [{
            "id": TASK_ID,
            "orderId": ORDER_ID,
            "allocationProposalId": "64f000000000000000000004",
            "qualityReworkProposalId": None,
            "title": "Weave baskets",
            "stage": "weaving",
            "quantity": 5,
            "status": "completed",
            "progress": 100,
            "assignedTo": {"id": "64f000000000000000000005", "name": "Member One"},
            "dueAt": None,
            "createdAt": datetime.now(timezone.utc),
            "updatedAt": datetime.now(timezone.utc),
        }] if self.tasks_enabled else []
        return BackendWorkTaskListResponse.model_validate({"tasks": tasks})

    async def create_quality_inspection(self, session_cookie, *, trace_id, inspection):
        assert session_cookie == "test-session"
        self.created.append((trace_id, inspection))
        record = proposal_record(trace_id, inspection)
        self.proposals[INSPECTION_ID] = record
        return QualityInspectionData.model_validate(record)

    async def get_quality_inspection(self, session_cookie, inspection_id):
        assert session_cookie == "test-session"
        return QualityInspectionData.model_validate(self.proposals[inspection_id])

    async def approve_quality_inspection(self, session_cookie, inspection_id):
        assert session_cookie == "test-session"
        self.approved.append(inspection_id)
        record = self.proposals[inspection_id]
        record["state"] = "approved"
        record["status"] = "rework_required" if record["rejectedQuantity"] else "passed"
        record["approvedAt"] = datetime.now(timezone.utc)
        record["approvedBy"] = "leader-id"
        record["auditHistory"].append({
            "action": "approved",
            "actorId": "leader-id",
            "timestamp": record["approvedAt"],
        })
        return QualityInspectionData.model_validate(record)

    async def reject_quality_inspection(self, session_cookie, inspection_id, *, reason=None):
        assert session_cookie == "test-session"
        self.rejected.append(inspection_id)
        record = self.proposals[inspection_id]
        record["state"] = "rejected"
        record["status"] = "rejected"
        record["rejectedAt"] = datetime.now(timezone.utc)
        record["rejectedBy"] = "leader-id"
        record["rejectionReason"] = reason
        record["auditHistory"].append({
            "action": "rejected",
            "actorId": "leader-id",
            "timestamp": record["rejectedAt"],
            "reason": reason,
        })
        return QualityInspectionData.model_validate(record)


def client_for(backend, identity=leader):
    app.dependency_overrides[get_verified_identity] = lambda: identity
    app.dependency_overrides[get_backend_client] = lambda: backend
    client = TestClient(app)
    client.cookies.set(get_settings().backend_session_cookie_name, "test-session")
    return client


def test_agent_requests_clarification_without_inventing_inspection_results() -> None:
    result = asyncio.run(run_quality_monitoring_agent({
        "agent": AgentKind.QUALITY_MONITORING,
        "payload": {},
        "identity": leader,
        "trace_id": uuid4(),
    }))

    assert result["execution_status"] == "clarification_required"
    assert result["operation_performed"] is False
    assert "existing order" in result["agent_output"]["missing_information"]
    assert "inspected quantity" in result["agent_output"]["missing_information"]


def test_agent_requires_actual_order_and_allocated_task_context() -> None:
    result = asyncio.run(run_quality_monitoring_agent({
        "agent": AgentKind.QUALITY_MONITORING,
        "payload": valid_payload(),
        "backend_context": {
            "order": {"id": ORDER_ID, "quantity": 5, "status": "quality_check"},
            "tasks": [],
        },
        "identity": leader,
        "trace_id": uuid4(),
    }))

    assert result["execution_status"] == "clarification_required"
    assert "allocated work tasks for this order" in result["agent_output"]["missing_information"]


def test_agent_rejects_mismatched_quantity_and_proposes_only_supplied_findings() -> None:
    state = {
        "agent": AgentKind.QUALITY_MONITORING,
        "payload": valid_payload(accepted_quantity=3),
        "backend_context": {
            "order": {"id": ORDER_ID, "quantity": 5, "status": "quality_check"},
            "tasks": [{"id": TASK_ID, "quantity": 5, "status": "completed"}],
        },
        "identity": leader,
        "trace_id": uuid4(),
    }
    invalid = asyncio.run(run_quality_monitoring_agent(state))
    assert invalid["execution_status"] == "invalid_request"

    state["payload"] = valid_payload(work_task_id=TASK_ID)
    ready = asyncio.run(run_quality_monitoring_agent(state))
    assert ready["execution_status"] == "proposal_ready"
    assert ready["agent_output"]["inspection"]["rejectedQuantity"] == 1
    assert ready["agent_output"]["inspection"]["defects"] == [
        {"category": "stitching_defect", "quantity": 1},
    ]


def test_api_creates_pending_quality_proposal_without_approval() -> None:
    backend = FakeBackend()
    client = client_for(backend)
    try:
        response = client.post(
            "/api/v1/agents/quality_monitoring/run",
            headers={"Origin": get_settings().frontend_origin},
            json={
                "agent": "quality_monitoring",
                "trace_id": str(uuid4()),
                "payload": valid_payload(),
            },
        )
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json()["execution_status"] == "awaiting_approval"
    assert response.json()["operation_performed"] is False
    assert response.json()["inspection"]["state"] == "pending"
    assert backend.get_order_calls == 1
    assert backend.list_tasks_calls == 1
    assert len(backend.created) == 1
    assert backend.approved == []


def test_api_records_only_explicit_leader_approval_or_rejection() -> None:
    backend = FakeBackend()
    client = client_for(backend)
    try:
        prepared = client.post(
            "/api/v1/agents/quality_monitoring/run",
            headers={"Origin": get_settings().frontend_origin},
            json={"agent": "quality_monitoring", "payload": valid_payload()},
        )
        inspection_id = prepared.json()["proposal_id"]
        approval = client.post(
            f"/api/v1/agents/quality_monitoring/proposals/{inspection_id}/approve",
            headers={"Origin": get_settings().frontend_origin},
            json={},
        )
    finally:
        app.dependency_overrides.clear()

    assert prepared.status_code == 200
    assert prepared.json()["execution_status"] == "awaiting_approval"
    assert approval.status_code == 200
    assert approval.json()["execution_status"] == "approved"
    assert approval.json()["inspection"]["status"] == "rework_required"
    assert backend.approved == [inspection_id]
    assert backend.rejected == []


def test_member_cannot_prepare_or_approve_quality_inspections() -> None:
    backend = FakeBackend()
    member = VerifiedIdentity(user_id="member-id", role="member", shg_id="tenant-id")
    client = client_for(backend, member)
    try:
        response = client.post(
            "/api/v1/agents/quality_monitoring/run",
            headers={"Origin": get_settings().frontend_origin},
            json={"agent": "quality_monitoring", "payload": valid_payload()},
        )
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 403
    assert backend.get_order_calls == 0
    assert backend.created == []
