"""The plain system status that every signed-in person may read."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

from app.common.listing.schemas import PaginationMetadata

PartKey = Literal["data", "signing_in", "files", "email"]
PartStatus = Literal["working", "slow", "not_working", "not_set_up", "set_up"]
PeriodKind = Literal["not_working", "slow"]
BackupState = Literal["on_time", "late", "no_schedule", "never_backed_up", "unknown"]
BackupResult = Literal["verified", "failed", "interrupted"]
WorkerKey = Literal[
    "automations", "report_scheduling", "comms_jobs", "provider_signout", "account_emails",
    "backup_runner",
]
WorkerState = Literal["running", "not_seen", "never_seen"]


class SystemPart(BaseModel):
    key: PartKey
    status: PartStatus


class OrganizationBackups(BaseModel):
    state: BackupState
    last_success_at: datetime | None
    last_result: BackupResult | None


class OrganizationStatus(BaseModel):
    """Freshness and counts for an admin of the bound organization; never sizes or run lists."""

    since: datetime
    backups: OrganizationBackups
    failed_jobs: int | None
    failed_sign_ins: int
    lockouts: int
    # Bytes of the organization's stored files; null when the server cannot read them.
    storage_used_bytes: int | None


class InstallationWorker(BaseModel):
    key: WorkerKey
    state: WorkerState
    last_seen_at: datetime | None


class InstallationStatus(BaseModel):
    """Installation-wide values for the installation owner only (R4)."""

    database_bytes: int | None
    database_measured_at: datetime | None
    workers: list[InstallationWorker]


class SystemStatusResponse(BaseModel):
    parts: list[SystemPart]
    version: str
    checked_at: datetime
    # Always present; null for everyone but an admin of the bound organization.
    organization: OrganizationStatus | None
    # Always present; null for everyone but the installation owner.
    installation: InstallationStatus | None


class HealthPeriod(BaseModel):
    part: PartKey
    kind: PeriodKind
    started_at: datetime
    # Null while the period still goes on.
    ended_at: datetime | None


class HealthPeriodListResponse(BaseModel):
    items: list[HealthPeriod]
    pagination: PaginationMetadata
    # The oldest kept sample, so the page does not claim days that were not checked.
    oldest_sample_at: datetime | None


UsagePart = Literal["data", "signing_in", "files", "other"]


class MachineSnapshot(BaseModel):
    """The machine's load right now."""

    cpu_percent: float
    cpu_count: int
    memory_used_bytes: int
    memory_total_bytes: int


class MachineHistoryPoint(BaseModel):
    """One 5-second machine sample; 180 points cover the last 15 minutes."""

    at: datetime
    cpu_percent: float
    memory_percent: float


class ProcessUsage(BaseModel):
    """One API server process of this installation."""

    label: str
    cpu_percent: float
    memory_bytes: int
    started_at: datetime


class DatabaseConnections(BaseModel):
    """Open database connections of one status part."""

    part: UsagePart
    label: str
    open: int
    # Null for parts whose connection state PostgreSQL hides from the runtime role.
    busy: int | None


class ActiveJobCount(BaseModel):
    kind: str
    state: str
    count: int


class UsageJobs(BaseModel):
    workers: list[InstallationWorker]
    active: list[ActiveJobCount] | None


class RouteTiming(BaseModel):
    """Timings of one route template over the last 15 minutes."""

    method: str
    route: str
    count: int
    p50_ms: int
    p95_ms: int
    max_ms: int
    failed: int


class RecentRequest(BaseModel):
    """One finished request: route template, status, duration, request ID tail."""

    at: datetime
    method: str
    route: str
    status: int
    duration_ms: int
    reference: str


class RequestSummary(BaseModel):
    """Whole-window request counts across all routes, not capped to the top-10 chart."""

    total: int
    ok: int
    client_error: int
    failed: int


class RequestTimelinePoint(BaseModel):
    """One 1-minute bucket of request volume and errors over the last 15 minutes."""

    at: datetime
    ok: int
    client_error: int
    failed: int


class DatabaseHistoryPoint(BaseModel):
    """One database size and readiness latency sample from the 30-day history."""

    at: datetime
    database_bytes: int | None
    data_ms: int | None


class StorageSnapshot(BaseModel):
    """Current database size, uploaded files size, server disk usage, and DB pool limit."""

    database_bytes: int | None
    files_bytes: int | None
    disk_used_bytes: int
    disk_total_bytes: int
    pool_open: int | None
    pool_max: int


class SystemUsageResponse(BaseModel):
    """Live installation load for the installation owner only (LU-C2 to LU-C5, LU-C9)."""

    sampled_at: datetime
    collecting_since: datetime
    process_count: int
    machine: MachineSnapshot
    history: list[MachineHistoryPoint]
    processes: list[ProcessUsage]
    database_connections: list[DatabaseConnections] | None
    jobs: UsageJobs
    storage: StorageSnapshot
    database_history: list[DatabaseHistoryPoint]
    request_summary: RequestSummary
    request_timeline: list[RequestTimelinePoint]
    routes: list[RouteTiming]
    requests: list[RecentRequest]
