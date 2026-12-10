import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FreshnessBadge } from './FreshnessBadge'

describe('FreshnessBadge', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders live mode with pulsing beacon and Shanghai timestamp', () => {
    const { container } = render(
      <FreshnessBadge
        status="live"
        asOf="2026-11-18"
        updatedAt="2026-11-18T02:15:30Z"
        liveCount={12}
      />,
    )

    const tag = screen.getByText('盘中实时 10:15:30').closest('.tag')
    expect(tag).toHaveClass('tag-green')
    expect(container.querySelector('.live-beacon')).toBeInTheDocument()
    expect(screen.getByText('· 已覆盖 12 只实时价')).toBeInTheDocument()
  })

  it('falls back to bare live label when updatedAt is missing', () => {
    render(<FreshnessBadge status="live" />)
    expect(screen.getByText('盘中实时')).toBeInTheDocument()
  })

  it('renders post_close and snapshot modes cleanly including null fallback', () => {
    const { rerender } = render(<FreshnessBadge status="post_close" asOf="2026-11-18" />)
    expect(screen.getByText('收盘叠加 2026-11-18').closest('.tag')).toHaveClass('tag-blue')

    rerender(<FreshnessBadge status="snapshot" asOf="2026-11-18" liveCount={0} />)
    expect(screen.getByText('收盘快照 2026-11-18').closest('.tag')).toHaveClass('tag-gray')
    expect(screen.queryByText(/已覆盖/)).not.toBeInTheDocument()

    rerender(<FreshnessBadge status={null} asOf="2026-11-17" />)
    expect(screen.getByText('收盘快照 2026-11-17').closest('.tag')).toHaveClass('tag-gray')
  })

  it('wires optional onRefresh button and isRefreshing loading state', () => {
    const onRefresh = vi.fn()
    const { rerender } = render(
      <FreshnessBadge status="live" onRefresh={onRefresh} isRefreshing={false} />,
    )

    const btn = screen.getByRole('button', { name: '刷新行情' })
    expect(btn).toHaveClass('btn-ghost', 'btn-xs')
    expect(btn).not.toBeDisabled()
    fireEvent.click(btn)
    expect(onRefresh).toHaveBeenCalledTimes(1)

    rerender(<FreshnessBadge status="live" onRefresh={onRefresh} isRefreshing={true} />)
    const loadingBtn = screen.getByRole('button', { name: '刷新中…' })
    expect(loadingBtn).toBeDisabled()
  })
})
