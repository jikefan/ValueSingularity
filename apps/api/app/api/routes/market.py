from __future__ import annotations

from fastapi import APIRouter, HTTPException, status

from app.api.deps import DatabaseUnavailableError, MarketServiceDep
from app.domain.models import MarketDiscoveryResponse, MarketOverview
from app.services.market import MarketSnapshotUnavailableError

router = APIRouter(tags=["market"])


@router.get("/market/overview", response_model=MarketOverview)
async def market_overview(
    service: MarketServiceDep,
    realtime: bool = True,
    refresh_quote: bool = False,
) -> MarketOverview:
    try:
        return await service.overview(realtime=realtime, refresh_quote=refresh_quote)
    except MarketSnapshotUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except DatabaseUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"数据库不可用: {exc}",
        ) from exc


@router.get("/market/discovery", response_model=MarketDiscoveryResponse)
async def market_discovery(
    service: MarketServiceDep,
    realtime: bool = True,
) -> MarketDiscoveryResponse:
    try:
        return await service.discovery(realtime=realtime)
    except MarketSnapshotUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except DatabaseUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"数据库不可用: {exc}",
        ) from exc
