import { formatShanghaiTime } from '../../lib/marketClock'
import type { QuoteFreshnessMode } from '../../types/api'
import { Tag } from './Tag'

type FreshnessBadgeProps = {
  status?: QuoteFreshnessMode | null
  asOf?: string | null
  updatedAt?: string | null
  liveCount?: number | null
  onRefresh?: () => void
  isRefreshing?: boolean
  refreshLabel?: string
}

function renderStatusTag(
  resolvedStatus: QuoteFreshnessMode,
  asOf: string | null | undefined,
  updatedAt: string | null | undefined,
) {
  switch (resolvedStatus) {
    case 'live': {
      const shanghaiTime = updatedAt ? formatShanghaiTime(updatedAt) : ''
      const text = shanghaiTime ? `盘中实时 ${shanghaiTime}` : '盘中实时'
      return (
        <Tag color="green">
          <span className="live-beacon freshness-beacon" aria-hidden="true" />
          <span>{text}</span>
        </Tag>
      )
    }
    case 'post_close': {
      const text = asOf ? `收盘叠加 ${asOf}` : '收盘叠加'
      return <Tag color="blue">{text}</Tag>
    }
    case 'snapshot': {
      const text = asOf ? `收盘快照 ${asOf}` : '收盘快照'
      return <Tag color="gray">{text}</Tag>
    }
    default: {
      const _exhaustive: never = resolvedStatus
      return _exhaustive
    }
  }
}

export function FreshnessBadge({
  status,
  asOf,
  updatedAt,
  liveCount,
  onRefresh,
  isRefreshing = false,
  refreshLabel = '刷新行情',
}: FreshnessBadgeProps) {
  const resolvedStatus: QuoteFreshnessMode = status ?? 'snapshot'

  return (
    <span className="freshness-badge">
      {renderStatusTag(resolvedStatus, asOf, updatedAt)}
      {liveCount !== null && liveCount !== undefined && liveCount > 0 ? (
        <span className="small muted freshness-live-count">{`· 已覆盖 ${liveCount} 只实时价`}</span>
      ) : null}
      {onRefresh ? (
        <button
          type="button"
          className="btn-ghost btn-xs"
          disabled={isRefreshing}
          onClick={onRefresh}
        >
          {isRefreshing ? '刷新中…' : refreshLabel}
        </button>
      ) : null}
    </span>
  )
}
