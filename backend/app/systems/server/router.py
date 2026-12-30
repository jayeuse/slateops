"""All ``/api/server`` routes. The shared dependency gives every route the same check."""

from fastapi import APIRouter, Depends

from app.systems.server.access import get_server_identity
from app.systems.server.accounts_router import router as accounts_router
from app.systems.server.levels_router import router as levels_router
from app.systems.server.maintenance_router import router as maintenance_router
from app.systems.server.monitoring_router import router as monitoring_router

router = APIRouter(prefix="/server", tags=["server"], dependencies=[Depends(get_server_identity)])
router.include_router(monitoring_router)
router.include_router(maintenance_router)
router.include_router(accounts_router)
router.include_router(levels_router)
