"""Aggregate local Identity and administrator session routes under one API router."""

from fastapi import APIRouter

from app.systems.access.auth.email_router import router as email_router
from app.systems.access.auth.ownership_router import router as ownership_router
from app.systems.access.auth.plan_router import router as plan_router
from app.systems.access.auth.router import router as identity_router
from app.systems.access.auth.rules_router import router as rules_router
from app.systems.access.device_recovery.router import router as device_recovery_router
from app.systems.access.invite_links.router import router as invite_links_router
from app.systems.access.registration.router import router as registration_router
from app.systems.access.users.invitations_router import router as invitations_router
from app.systems.access.users.sessions_router import auth_router as self_sessions_router
from app.systems.access.users.sessions_router import router as admin_sessions_router

router = APIRouter()
router.include_router(identity_router)
router.include_router(email_router)
router.include_router(plan_router)
router.include_router(ownership_router)
router.include_router(invitations_router)
router.include_router(self_sessions_router)
router.include_router(admin_sessions_router)
router.include_router(rules_router)
router.include_router(registration_router)
router.include_router(invite_links_router)
router.include_router(device_recovery_router)
