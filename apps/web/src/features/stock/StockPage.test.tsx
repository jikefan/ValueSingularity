import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScoreRing } from '../../components/ui/ScoreRing'
import { AuthProvider } from '../../lib/AuthProvider'
import { setAccessToken } from '../../lib/api'
import type { ChartOption } from '../../lib/charts'
import { LIGHT_CHART_COLORS } from '../../lib/chartTheme'
import { createQueryClient } from '../../lib/queryClient'
import { solveImpliedFcfCagrPct } from '../../lib/reverseDcfSolver'
import { VIEW_MODE_STORAGE_KEY } from '../../lib/viewMode'
import type {
  AiPreferences,
  DevilsAdvocateRequest,
  DevilsAdvocateResponse,
  FalsifyRule,
  JournalCreate,
  JournalEntryItem,
  MdaDiffRequest,
  MdaDiffResponse,
  StockDetail,
  StockForensicsSection,
  StockScreenerResponse,
  StockSnapshotPayload,
  TokenResponse,
  UserProfile,
  WatchlistItem,
  WatchlistUpsert,
} from '../../types/api'
import { StockPage } from './StockPage'
import { formatStockDossierMarkdown } from './stockHelpers'

const capturedChartOptions = new Map<string, ChartOption>()

vi.mock('../../lib/charts', () => ({
  Chart: ({ ariaLabel, option }: { ariaLabel?: string; option: ChartOption }) => {
    if (ariaLabel) {
      capturedChartOptions.set(ariaLabel, option)
    }
    return <div role="img" aria-label={ariaLabel} />
  },
}))

const SAMPLE_USER: UserProfile = {
  id: '33333333-3333-3333-3333-333333333333',
  email: 'stock@example.com',
  phone: null,
  display_name: '护城河研究员',
  email_verified: true,
  plan_tier: 'pro',
  plan_expires_at: null,
  created_at: '2026-11-22T00:00:00Z',
}

const SAMPLE_STOCK: StockDetail = {
  code: '600519',
  name: '贵州茅台',
  exchange: 'SH',
  industry_sw1: '食品饮料',
  industry_sw2: '白酒Ⅱ',
  list_date: '2001-08-27',
  is_st: false,
  is_active: true,
  snapshot_available: true,
}

const SAMPLE_SNAPSHOT: StockSnapshotPayload = {
  schema_version: 1,
  code: '600519',
  name: '贵州茅台',
  exchange: 'SH',
  industry_sw1: '食品饮料',
  industry_sw2: '白酒Ⅱ',
  as_of: '2026-11-20',
  generated_at: '2026-11-20T10:00:00Z',
  data_source: 'akshare',
  annual_trends: [
    {
      year: 2024,
      revenue_yuan: 1.5e11,
      net_profit_yuan: 7.5e10,
      deduct_net_profit_yuan: 7.45e10,
      ocf_yuan: 8.1e10,
      fcf_yuan: 7.8e10,
      roe_pct: 31.2,
      gross_margin_pct: 91.8,
      net_margin_pct: 50.0,
      net_cash_yuan: 1.6e11,
      rd_ratio_pct: 0.42,
    },
    {
      year: 2025,
      revenue_yuan: 1.74e11,
      net_profit_yuan: 8.6e10,
      deduct_net_profit_yuan: 8.55e10,
      ocf_yuan: 9.2e10,
      fcf_yuan: 8.9e10,
      roe_pct: 32.5,
      gross_margin_pct: 92.1,
      net_margin_pct: 49.4,
      net_cash_yuan: 1.85e11,
      rd_ratio_pct: 0.45,
    },
  ],
  valuation: {
    latest_trade_date: '2026-11-20',
    close: 1520.0,
    total_mv_yuan: 1.91e12,
    pe_ttm: 22.1,
    pe_percentile_5y: 18.4,
    pe_percentile_10y: 26.5,
    pb: 7.8,
    pb_percentile_10y: 24.0,
    dividend_yield_pct: 3.45,
    graham_number: 1380.5,
    graham_margin_pct: -10.11,
    peg: 1.38,
    history: [
      { trade_date: '2025-11-20', close: 1480.0, pe_ttm: 21.8, pb: 7.5, total_mv_yuan: 1.86e12 },
      { trade_date: '2026-11-20', close: 1520.0, pe_ttm: 22.1, pb: 7.8, total_mv_yuan: 1.91e12 },
    ],
  },
  reverse_dcf: {
    solvable: true,
    note: '当前市值隐含未来 10 年 FCF 年化增速约 8.42%，低于近 5 年营收复合增速。',
    market_cap_yuan: 1.91e12,
    enterprise_value_yuan: 1.725e12,
    net_cash_yuan: 1.85e11,
    base_fcf_yuan: 8.35e10,
    base_fcf_years: 3,
    discount_rate_pct: 9.0,
    terminal_multiple: 12.0,
    implied_fcf_cagr_pct: 8.42,
    historical_revenue_cagr_pct: 14.8,
    implied_vs_history_gap_pct: -6.38,
    sensitivity: [
      { discount_rate_pct: 8.0, terminal_multiple: 10.0, implied_fcf_cagr_pct: 8.15 },
      { discount_rate_pct: 8.0, terminal_multiple: 12.0, implied_fcf_cagr_pct: 7.1 },
      { discount_rate_pct: 8.0, terminal_multiple: 15.0, implied_fcf_cagr_pct: 5.8 },
      { discount_rate_pct: 9.0, terminal_multiple: 10.0, implied_fcf_cagr_pct: 9.55 },
      { discount_rate_pct: 9.0, terminal_multiple: 12.0, implied_fcf_cagr_pct: 8.42 },
      { discount_rate_pct: 9.0, terminal_multiple: 15.0, implied_fcf_cagr_pct: 7.02 },
      { discount_rate_pct: 10.0, terminal_multiple: 10.0, implied_fcf_cagr_pct: 11.1 },
      { discount_rate_pct: 10.0, terminal_multiple: 12.0, implied_fcf_cagr_pct: 9.88 },
      { discount_rate_pct: 10.0, terminal_multiple: 15.0, implied_fcf_cagr_pct: 8.4 },
    ],
  },
  financial_ct: {
    overall_status: 'yellow',
    red_count: 0,
    yellow_count: 1,
    green_count: 6,
    checks: [
      {
        rule_id: 'dual_high_cash_debt',
        title: '存贷双高扫描',
        status: 'green',
        summary: '货币资金充沛且有息负债极低。',
        threshold: '货币资金/总资产 >= 25% 且 有息负债/总资产 >= 25%',
        value_text: '现金占比 58.2% / 负债占比 0.4%',
        evidences: [
          {
            year: 2025,
            label: '2025 年报存贷对照',
            metrics: {
              monetary_funds_yuan: 1.86e11,
              interest_debt_yuan: 1.2e9,
              cash_to_assets_pct: 58.2,
              debt_to_assets_pct: 0.4,
            },
          },
        ],
      },
      {
        rule_id: 'stalled_cip',
        title: '在建工程不转固',
        status: 'green',
        summary: '在建工程占比可控，无异常长期挂账。',
        threshold: '连续3年在建工程/总资产 >= 10%',
        value_text: '在建占比 2.1%',
        evidences: [],
      },
      {
        rule_id: 'ocf_profit_divergence',
        title: '现金流与利润背离',
        status: 'green',
        summary: '经营现金流连续高于归母净利润。',
        threshold: '近3年平均净现比 < 0.8',
        value_text: '净现比 1.07x',
        evidences: [],
      },
      {
        rule_id: 'receivable_inventory_bloat',
        title: '应收与存货膨胀',
        status: 'yellow',
        summary: '基酒存货随扩产温和上升，需关注渠道动销。',
        threshold: '两金增速连续显著高于营收增速',
        value_text: '增速差 +4.2%',
        evidences: [
          {
            year: 2025,
            label: '2025 两金占款变化',
            metrics: {
              receivable_yuan: 1.1e9,
              inventory_yuan: 5.2e10,
              tied_to_revenue_pct: 30.5,
              growth_gap_pct: 4.2,
            },
          },
        ],
      },
      {
        rule_id: 'goodwill_overhang',
        title: '商誉减值悬顶',
        status: 'green',
        summary: '账面无商誉包袱。',
        threshold: '商誉/归母净资产 >= 20%',
        value_text: '0.00%',
        evidences: [],
      },
      {
        rule_id: 'equity_pledge',
        title: '大股东股权质押',
        status: 'green',
        summary: '全市场质押比例为 0.00%。',
        threshold: '质押比例 >= 15% 黄灯 / >= 30% 红灯',
        value_text: '0.00%',
        evidences: [],
      },
      {
        rule_id: 'audit_opinion',
        title: '审计意见扫描',
        status: 'green',
        summary: '历年均获标准无保留审计意见。',
        threshold: '出现非标审计意见直接红灯',
        value_text: '标准无保留意见',
        evidences: [
          {
            year: 2025,
            label: '2025 年报审计意见',
            metrics: { audit_opinion: '标准无保留意见' },
          },
        ],
      },
    ],
  },
  shareholder_return: {
    window_years: 5,
    total_dividend_yuan: 2.6e11,
    total_repurchase_yuan: 6e9,
    total_equity_financing_yuan: 0,
    net_return_yuan: 2.66e11,
    total_fcf_yuan: 3.5e11,
    fcf_coverage_ratio: 1.32,
    current_dividend_yield_pct: 3.45,
    status: 'green',
    verdict: '近 5 年累计净回馈 2,660 亿元，自由现金流覆盖倍数 1.32x，回馈质量极高。',
    series: [
      {
        year: 2024,
        dividend_yuan: 5.8e10,
        repurchase_yuan: 0,
        equity_financing_yuan: 0,
        net_return_yuan: 5.8e10,
        fcf_yuan: 7.8e10,
      },
      {
        year: 2025,
        dividend_yuan: 6.4e10,
        repurchase_yuan: 6e9,
        equity_financing_yuan: 0,
        net_return_yuan: 7.0e10,
        fcf_yuan: 8.9e10,
      },
    ],
  },
  moat: {
    roe_5y_avg_pct: 31.8,
    roe_10y_min_pct: 25.4,
    gross_margin_latest_pct: 92.1,
    gross_margin_5y_std_pct: 0.35,
    roic_approx_pct: 34.6,
    dimensions: [
      {
        key: 'pricing_power',
        label: '定价权与毛利率护城河',
        score: 96,
        summary: '毛利率长期稳定在 91% 以上且波动率极低。',
      },
      {
        key: 'capital_efficiency',
        label: '超额资本回报持续性',
        score: 92,
        summary: '十年最低 ROE 仍高于 25%，ROIC 显著高于资本成本。',
      },
    ],
  },
  growth: {
    revenue_cagr_3y_pct: 15.2,
    revenue_cagr_5y_pct: 14.8,
    profit_cagr_5y_pct: 16.1,
    deduct_profit_cagr_5y_pct: 15.9,
    rd_ratio_latest_pct: 0.45,
    capex_to_ocf_latest_pct: 3.26,
  },
  radar: {
    scoring_profile: 'standard',
    profitability: 95,
    moat: 94,
    balance_sheet: 92,
    cashflow_quality: 90,
    valuation_margin: 74,
    total_score: 89,
    bear_cases: ['高端白酒商务消费景气度受宏观周期影响。'],
  },
  peer_metrics: {
    code: '600519',
    name: '贵州茅台',
    exchange: 'SH',
    industry_sw1: '食品饮料',
    as_of: '2026-11-20',
    close: 1520.0,
    total_mv_yuan: 1.91e12,
    pe_ttm: 22.1,
    pe_percentile_10y: 26.5,
    pb: 7.8,
    roe_5y_avg_pct: 31.8,
    gross_margin_latest_pct: 92.1,
    net_cash_to_mv_pct: 9.69,
    ocf_to_profit_5y_pct: 107.2,
    shareholder_yield_pct: 3.66,
    implied_fcf_cagr_pct: 8.42,
    ct_red_count: 0,
    ct_yellow_count: 1,
    total_score: 89,
    is_financial: false,
  },
  pledge_ratio_pct: 0.0,
  pledge_date: '2026-11-20',
  latest_audit_opinion: '标准无保留意见',
  formula_notes: {
    radar: '五维雷达按确定性定量规则映射至 0–100 分。',
    reverse_dcf: '逆向 DCF 仅反推隐含未来十年 FCF 年化增速，不输出主观目标价。',
    shareholder_return: '股东净回报 = 累计现金分红 + 累计回购 - 累计股权再融资。',
    ct_scanner: '财务排雷 CT 共扫描 7 项本土风险，支持下钻历年科目。',
  },
}

const SAMPLE_TOKEN: TokenResponse = {
  access_token: 'stock-token',
  token_type: 'bearer',
  expires_in: 900,
  user: SAMPLE_USER,
}

const SAMPLE_AI_PREFS: AiPreferences = {
  prefer_rule_only: false,
  byok_enabled: false,
  byok_base_url_masked: null,
  byok_api_key_configured: false,
  byok_api_key_masked: null,
  byok_model: 'gpt-4o-mini',
  quota: {
    plan_tier: 'pro',
    daily_limit: 5,
    used_today: 1,
    remaining_today: 4,
    byok_active: false,
    resets_at_shanghai: '2026-11-23 24:00 CST',
  },
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function asRequest(input: RequestInfo | URL): Request {
  if (input instanceof Request) {
    return input
  }
  throw new Error('Expected Request instance')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isJournalAction(value: unknown): value is JournalCreate['action'] {
  return (
    value === 'buy' || value === 'add' || value === 'trim' || value === 'sell' || value === 'pass'
  )
}

function isFalsifyOp(value: unknown): value is FalsifyRule['op'] {
  return value === 'lt' || value === 'lte' || value === 'gt' || value === 'gte' || value === 'eq'
}

function parseFalsifyRules(raw: unknown): FalsifyRule[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const rules: FalsifyRule[] = []
  for (const item of raw) {
    if (
      isRecord(item) &&
      typeof item.metric === 'string' &&
      isFalsifyOp(item.op) &&
      typeof item.value === 'number' &&
      typeof item.periods === 'number'
    ) {
      rules.push({
        metric: item.metric,
        op: item.op,
        value: item.value,
        periods: item.periods,
      })
    }
  }
  return rules
}

function parseJournalCreate(raw: string): JournalCreate {
  const parsed: unknown = JSON.parse(raw)
  if (
    !isRecord(parsed) ||
    typeof parsed.code !== 'string' ||
    !isJournalAction(parsed.action) ||
    typeof parsed.reason !== 'string' ||
    typeof parsed.falsify_condition !== 'string' ||
    typeof parsed.benchmark_code !== 'string'
  ) {
    throw new Error('Invalid JournalCreate payload')
  }
  const falsifyRules = parseFalsifyRules(parsed.falsify_rules)
  return {
    code: parsed.code,
    name: typeof parsed.name === 'string' ? parsed.name : null,
    action: parsed.action,
    reason: parsed.reason,
    falsify_condition: parsed.falsify_condition,
    price: typeof parsed.price === 'number' ? parsed.price : null,
    max_drawdown: typeof parsed.max_drawdown === 'number' ? parsed.max_drawdown : null,
    emotion: typeof parsed.emotion === 'string' ? parsed.emotion : null,
    benchmark_code: parsed.benchmark_code,
    ...(falsifyRules ? { falsify_rules: falsifyRules } : {}),
  }
}

function parseWatchlistUpsert(raw: string): WatchlistUpsert {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || typeof parsed.code !== 'string' || typeof parsed.name !== 'string') {
    throw new Error('Invalid WatchlistUpsert payload')
  }
  return {
    code: parsed.code,
    name: parsed.name,
    industry: typeof parsed.industry === 'string' ? parsed.industry : null,
    alert_enabled: Boolean(parsed.alert_enabled),
  }
}

function parseDevilsAdvocateRequest(raw: string): DevilsAdvocateRequest {
  const parsed: unknown = JSON.parse(raw)
  if (
    !isRecord(parsed) ||
    typeof parsed.code !== 'string' ||
    !isJournalAction(parsed.action) ||
    typeof parsed.reason !== 'string' ||
    typeof parsed.falsify_condition !== 'string' ||
    (parsed.mode !== 'auto' && parsed.mode !== 'rule_only')
  ) {
    throw new Error('Invalid DevilsAdvocateRequest payload')
  }
  return {
    code: parsed.code,
    action: parsed.action,
    reason: parsed.reason,
    falsify_condition: parsed.falsify_condition,
    mode: parsed.mode,
  }
}

function parseMdaDiffRequest(raw: string): MdaDiffRequest {
  const parsed: unknown = JSON.parse(raw)
  if (
    !isRecord(parsed) ||
    typeof parsed.code !== 'string' ||
    typeof parsed.previous_period_label !== 'string' ||
    typeof parsed.current_period_label !== 'string' ||
    typeof parsed.previous_text !== 'string' ||
    typeof parsed.current_text !== 'string' ||
    (parsed.mode !== 'auto' && parsed.mode !== 'rule_only')
  ) {
    throw new Error('Invalid MdaDiffRequest payload')
  }
  return {
    code: parsed.code,
    previous_period_label: parsed.previous_period_label,
    current_period_label: parsed.current_period_label,
    previous_text: parsed.previous_text,
    current_text: parsed.current_text,
    mode: parsed.mode,
  }
}

function renderStockPage(initialEntry = '/stock/600519') {
  const client = createQueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  })

  return render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/stock/:code" element={<StockPage />} />
            <Route path="/compare" element={<div>同业对比页面</div>} />
            <Route path="/login" element={<div>登录页面</div>} />
            <Route path="/me" element={<div>我的自选页</div>} />
            <Route path="/" element={<div>市场主页</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  )
}

describe('StockPage', () => {
  afterEach(() => {
    cleanup()
    capturedChartOptions.clear()
    setAccessToken(null)
    vi.restoreAllMocks()
    delete document.documentElement.dataset.theme
    window.localStorage.clear()
    Object.defineProperty(window, 'innerWidth', {
      value: 1024,
      configurable: true,
      writable: true,
    })
  })

  it('lights up all 10 tabs from StockSnapshotPayload including Forensics, Reverse DCF matrix, and CT drill-down', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const request = asRequest(input)
      const pathname = new URL(request.url).pathname

      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600519')

    expect(await screen.findByRole('heading', { name: '贵州茅台' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '同业对比' })).toHaveAttribute(
      'href',
      '/compare?codes=600519',
    )
    expect(screen.getByRole('link', { name: '登录后加入自选' })).toHaveAttribute(
      'href',
      '/login?redirect=%2Fstock%2F600519',
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(10)
    expect(tabs[1]).toHaveTextContent('利润真相')

    expect(await screen.findByRole('img', { name: '五维评分雷达图' })).toBeInTheDocument()
    expect(screen.getByText('综合评分 89 / 100')).toBeInTheDocument()
    expect(screen.getByText('高端白酒商务消费景气度受宏观周期影响。')).toBeInTheDocument()
    expect(screen.queryByText('利润含金量与表内结构速览')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '利润真相' }))
    expect(await screen.findByText('当前快照暂未包含利润真相深拆字段')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '财务分析' }))
    expect(await screen.findByRole('img', { name: '十年财务趋势图' })).toBeInTheDocument()
    expect(screen.getByText('1,740.00')).toBeInTheDocument()
    expect(screen.getByText('32.50%')).toBeInTheDocument()
    expect(capturedChartOptions.get('十年财务趋势图')).toMatchObject({
      grid: { top: 56 },
      legend: { top: 0, type: 'scroll' },
      yAxis: [{ nameGap: 14 }, { nameGap: 14 }],
    })

    fireEvent.click(screen.getByRole('tab', { name: '护城河' }))
    expect(await screen.findByText('定价权与毛利率护城河')).toBeInTheDocument()
    expect(screen.getByText('34.60%')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    expect(await screen.findByRole('img', { name: '历史估值走势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('历史估值走势图')).toMatchObject({
      grid: { top: 56 },
      legend: { top: 0, type: 'scroll' },
      yAxis: [{ nameGap: 14 }, { nameGap: 14 }],
    })
    expect(screen.getByText(/估值口径提示：格雷厄姆公式偏重静态净资产/)).toBeInTheDocument()
    expect(screen.queryByText(/对茅台/)).not.toBeInTheDocument()
    expect(screen.getByText('Reverse DCF 逆向估值反推器')).toBeInTheDocument()
    expect(screen.getAllByText('+8.42%')).toHaveLength(2)
    expect(screen.getByText('+14.80%')).toBeInTheDocument()
    expect(screen.getByText('-6.38%')).toBeInTheDocument()
    expect(screen.getByText('+11.10%').closest('td')).toBeInTheDocument()
    expect(screen.getByText(/不输出主观目标价/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '增长引擎' }))
    expect(await screen.findByRole('img', { name: '盈利能力与研发投入趋势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('盈利能力与研发投入趋势图')).toMatchObject({
      grid: { top: 56 },
      legend: { top: 0, type: 'scroll' },
      yAxis: { nameGap: 14 },
    })
    expect(screen.getByText('15.20%')).toBeInTheDocument()
    expect(screen.getByText('3.26%')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '机构视角' }))
    expect(await screen.findByText('标准无保留意见')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '对比同行标的（打开矩阵）' })).toHaveAttribute(
      'href',
      '/compare?codes=600519',
    )

    fireEvent.click(screen.getByRole('tab', { name: '治理' }))
    expect(await screen.findByRole('img', { name: '股东净回报柱状图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('股东净回报柱状图')).toMatchObject({
      grid: { top: 56 },
      legend: { top: 0, type: 'scroll' },
      yAxis: { nameGap: 14 },
    })
    expect(
      screen.queryByText('含本年度截至目前公告的分红/回购进度，年度尚未收官'),
    ).not.toBeInTheDocument()
    expect(screen.getByText('现金回馈充裕')).toBeInTheDocument()
    expect(screen.getByText('1.32x')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '风险排雷' }))
    expect(await screen.findByText('存贷双高扫描')).toBeInTheDocument()
    expect(screen.getByText('应收与存货膨胀')).toBeInTheDocument()
    expect(screen.getByText('登录后对比连续两期年报管理层讨论与财务口径变化')).toBeInTheDocument()
    const expandButtons = screen.getAllByRole('button', { name: /展开历年证据/ })
    expect(expandButtons).toHaveLength(3)
    const firstExpandBtn = expandButtons[0]
    expect(firstExpandBtn).toBeDefined()
    if (firstExpandBtn) {
      fireEvent.click(firstExpandBtn)
    }
    expect(await screen.findByText('2025 年报存贷对照')).toBeInTheDocument()
    expect(screen.getByText('1,860.00 亿元')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '投资决策' }))
    expect(await screen.findByText('最新价 1,520.00')).toBeInTheDocument()
    expect(screen.getByText('隐含 FCF 增速 +8.42%')).toBeInTheDocument()
  })

  it('renders Reverse DCF unsolvable fallback note clearly', async () => {
    const unsolvableSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      reverse_dcf: {
        ...SAMPLE_SNAPSHOT.reverse_dcf,
        solvable: false,
        implied_fcf_cagr_pct: null,
        implied_vs_history_gap_pct: null,
        base_fcf_yuan: -1.5e9,
        note: '近 3 年平均自由现金流为负，无法反推隐含增速。',
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(unsolvableSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600519')
    fireEvent.click(await screen.findByRole('tab', { name: '估值' }))

    expect(await screen.findByText('不可求解回退说明：')).toBeInTheDocument()
    expect(screen.getByText('近 3 年平均自由现金流为负，无法反推隐含增速。')).toBeInTheDocument()
  })

  it('auto-syncs snapshot_available=false without 404 roundtrip, recovers 404 snapshot transparently, and falls back cleanly on 503 with retry and curated links', async () => {
    const unsyncedDetail: StockDetail = {
      ...SAMPLE_STOCK,
      code: '000999',
      name: '*ST样本',
      exchange: 'SZ',
      is_st: true,
      is_active: false,
      snapshot_available: false,
    }
    const syncedDetail: StockDetail = {
      ...unsyncedDetail,
      snapshot_available: true,
    }
    const syncedUnsyncedSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      code: '000999',
      name: '*ST样本',
      exchange: 'SZ',
    }
    const screenerSample: StockScreenerResponse = {
      total_synced: 2,
      filtered_count: 2,
      industries: ['食品饮料', '银行'],
      items: [
        {
          code: '600519',
          name: '贵州茅台',
          exchange: 'SH',
          industry_sw1: '食品饮料',
          as_of: '2026-11-20',
          close: 1520,
          pe_ttm: 22.1,
          pe_percentile_10y: 26.5,
          pb: 7.8,
          roe_5y_avg_pct: 31.8,
          dividend_yield_pct: 3.45,
          ct_red_count: 0,
          ct_yellow_count: 1,
          ct_green_count: 6,
          valuation_margin: 74,
          total_score: 89,
          is_financial: false,
        },
        {
          code: '600036',
          name: '招商银行',
          exchange: 'SH',
          industry_sw1: '银行',
          as_of: '2026-11-20',
          close: 38.5,
          pe_ttm: 6.2,
          pe_percentile_10y: 22.0,
          pb: 0.92,
          roe_5y_avg_pct: 14.2,
          dividend_yield_pct: 5.4,
          ct_red_count: 0,
          ct_yellow_count: 0,
          ct_green_count: 3,
          valuation_margin: 82,
          total_score: 82,
          is_financial: true,
        },
      ],
    }

    let resolveAutoSync: ((response: Response) => void) | undefined
    const deferredAutoSync = new Promise<Response>((resolve) => {
      resolveAutoSync = resolve
    })
    let hasSynced000999 = false
    let getSnapshot000999Count = 0
    let sync000999Count = 0

    let snapshot600519GetCount = 0
    let sync600519Count = 0

    let failSyncMode = false
    let sync000999FailureAttempts = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const request = asRequest(input)
      const pathname = new URL(request.url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/000999') {
        return Promise.resolve(jsonResponse(hasSynced000999 ? syncedDetail : unsyncedDetail, 200))
      }
      if (pathname === '/api/stocks/000999/snapshot') {
        getSnapshot000999Count += 1
        return Promise.resolve(jsonResponse({ detail: 'unexpected' }, 500))
      }
      if (pathname === '/api/stocks/000999/sync' && request.method === 'POST') {
        if (failSyncMode) {
          sync000999FailureAttempts += 1
          if (sync000999FailureAttempts === 1) {
            return Promise.resolve(jsonResponse({ detail: '上游财报源暂不可用' }, 503))
          }
          hasSynced000999 = true
          return Promise.resolve(jsonResponse(syncedUnsyncedSnapshot, 200))
        }
        sync000999Count += 1
        return deferredAutoSync
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        snapshot600519GetCount += 1
        return Promise.resolve(jsonResponse({ detail: '尚未生成快照' }, 404))
      }
      if (pathname === '/api/stocks/600519/sync' && request.method === 'POST') {
        sync600519Count += 1
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      if (pathname === '/api/stocks/screener') {
        return Promise.resolve(jsonResponse(screenerSample, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    // 1. Happy path: snapshot_available=false skips GET /snapshot and auto-syncs seamlessly into all 9 tabs.
    const autoSyncView = renderStockPage('/stock/000999')
    expect(await screen.findByRole('heading', { name: '*ST样本' })).toBeInTheDocument()
    expect(screen.getByText('自动同步中')).toBeInTheDocument()
    expect(
      screen.getByText('正在同步并计算 000999 *ST样本 深度财报与估值快照（首次约需 5–8 秒）...'),
    ).toBeInTheDocument()
    expect(getSnapshot000999Count).toBe(0)
    expect(sync000999Count).toBe(1)

    hasSynced000999 = true
    if (!resolveAutoSync) {
      throw new Error('Expected auto-sync resolver')
    }
    resolveAutoSync(jsonResponse(syncedUnsyncedSnapshot, 200))

    expect(await screen.findByRole('img', { name: '五维评分雷达图' })).toBeInTheDocument()
    expect(screen.getByText('已预计算快照')).toBeInTheDocument()
    expect(sync000999Count).toBe(1)

    // Glossary ? buttons in StockPage KPI header & meta strip open portal tooltip.
    fireEvent.click(screen.getByRole('button', { name: '解释：综合雷达评分' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('0–100')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    autoSyncView.unmount()

    // 2. Stale hint (snapshot_available=true, GET /snapshot returns 404) transparently recovers via POST /sync.
    const staleHintView = renderStockPage('/stock/600519')
    expect(await screen.findByRole('img', { name: '五维评分雷达图' })).toBeInTheDocument()
    expect(snapshot600519GetCount).toBe(1)
    expect(sync600519Count).toBe(1)
    staleHintView.unmount()

    // 3. 503 failure fallback renders ErrorBlock + retry + Decision/Compare/curated links and recovers on retry.
    failSyncMode = true
    hasSynced000999 = false
    renderStockPage('/stock/000999')
    expect(await screen.findByText('深度分析快照加载失败')).toBeInTheDocument()
    expect(screen.getByText('上游财报源暂不可用')).toBeInTheDocument()
    expect(screen.queryByText(/python -m app\.cli\.sync/)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回价值击球区' })).toHaveAttribute('href', '/')
    expect(await screen.findByRole('link', { name: /招商银行/ })).toHaveAttribute(
      'href',
      '/stock/600036',
    )

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('img', { name: '五维评分雷达图' })).toBeInTheDocument()
    expect(sync000999FailureAttempts).toBe(2)
  })

  it('shows invalid code state and 404 coverage guidance plus 503 retry recovery without CLI leaks', async () => {
    let stockAttempts = 0
    const screenerSample: StockScreenerResponse = {
      total_synced: 1,
      filtered_count: 1,
      industries: ['食品饮料'],
      items: [
        {
          code: '600519',
          name: '贵州茅台',
          exchange: 'SH',
          industry_sw1: '食品饮料',
          as_of: '2026-11-20',
          close: 1520,
          pe_ttm: 22.1,
          pe_percentile_10y: 26.5,
          pb: 7.8,
          roe_5y_avg_pct: 31.8,
          dividend_yield_pct: 3.45,
          ct_red_count: 0,
          ct_yellow_count: 1,
          ct_green_count: 6,
          valuation_margin: 74,
          total_score: 89,
          is_financial: false,
        },
      ],
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const request = asRequest(input)
      const pathname = new URL(request.url).pathname

      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/999999') {
        return Promise.resolve(jsonResponse({ detail: '未找到股票 999999' }, 404))
      }
      if (pathname === '/api/stocks/screener') {
        return Promise.resolve(jsonResponse(screenerSample, 200))
      }
      if (pathname === '/api/stocks/600519') {
        stockAttempts += 1
        if (stockAttempts === 1) {
          return Promise.resolve(jsonResponse({ detail: '数据库连接暂时中断' }, 503))
        }
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const { unmount } = renderStockPage('/stock/invalid')
    expect(screen.getByText('股票代码格式无效')).toBeInTheDocument()
    unmount()

    const notFoundView = renderStockPage('/stock/999999')
    expect(await screen.findByText('未找到股票 999999')).toBeInTheDocument()
    expect(screen.queryByText(/python -m app\.cli\.sync/)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回价值击球区' })).toHaveAttribute('href', '/')
    expect(await screen.findByRole('link', { name: /贵州茅台/ })).toHaveAttribute(
      'href',
      '/stock/600519',
    )
    notFoundView.unmount()

    renderStockPage('/stock/600519')
    expect(await screen.findByText('个股信息加载失败')).toBeInTheDocument()
    expect(screen.getByText('数据库连接暂时中断')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('heading', { name: '贵州茅台' })).toBeInTheDocument()
    expect(screen.getByText('已预计算快照')).toBeInTheDocument()
  })

  it('validates journal reason/falsify_condition, submits pass decision, deletes entry, and adds to watchlist', async () => {
    let journalState: JournalEntryItem[] = []
    let watchlistState: WatchlistItem[] = []
    let postCalled = false
    let putWatchlistCalled = false
    let postWatchlistCalled = false
    let createdPayload: JournalCreate | null = null
    let watchlistPayload: WatchlistUpsert | null = null
    let deletedEntryId: number | null = null

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh' && request.method === 'POST') {
        return jsonResponse(SAMPLE_TOKEN, 200)
      }
      if (url.pathname === '/api/stocks/600519' && request.method === 'GET') {
        return jsonResponse(SAMPLE_STOCK, 200)
      }
      if (url.pathname === '/api/stocks/600519/snapshot' && request.method === 'GET') {
        return jsonResponse(SAMPLE_SNAPSHOT, 200)
      }
      if (url.pathname === '/api/watchlist' && request.method === 'GET') {
        return jsonResponse(watchlistState, 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'GET') {
        return jsonResponse(journalState, 200)
      }
      if (url.pathname === '/api/ai/preferences' && request.method === 'GET') {
        return jsonResponse(SAMPLE_AI_PREFS, 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'POST') {
        postCalled = true
        const body = parseJournalCreate(await request.clone().text())
        createdPayload = body
        const created: JournalEntryItem = {
          id: 42,
          code: body.code,
          name: body.name ?? null,
          action: body.action,
          reason: body.reason,
          falsify_condition: body.falsify_condition,
          falsify_rules: null,
          max_drawdown: body.max_drawdown ?? null,
          emotion: body.emotion ?? null,
          price: body.price ?? null,
          benchmark_code: body.benchmark_code,
          benchmark_price: null,
          created_at: '2026-11-22T12:00:00Z',
        }
        journalState = [created, ...journalState]
        return jsonResponse(created, 201)
      }
      if (url.pathname === '/api/journal/42' && request.method === 'DELETE') {
        deletedEntryId = 42
        journalState = journalState.filter((entry) => entry.id !== 42)
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/api/watchlist' && request.method === 'PUT') {
        putWatchlistCalled = true
        return jsonResponse({ detail: 'PUT should not be called by quick-add' }, 500)
      }
      if (url.pathname === '/api/watchlist' && request.method === 'POST') {
        postWatchlistCalled = true
        const body = parseWatchlistUpsert(await request.clone().text())
        watchlistPayload = body
        const item: WatchlistItem = {
          code: body.code,
          name: body.name,
          industry: body.industry ?? null,
          note: null,
          target_price: null,
          target_pe_percentile: null,
          target_dividend_yield: null,
          alert_enabled: body.alert_enabled,
          added_at: '2026-11-22T12:00:00Z',
          updated_at: '2026-11-22T12:00:00Z',
        }
        watchlistState = [item]
        return jsonResponse(item, 200)
      }
      return jsonResponse({ detail: `Unhandled ${request.method} ${url.pathname}` }, 500)
    })

    renderStockPage('/stock/600519')

    const addWatchlistBtn = await screen.findByRole('button', { name: '加入自选愿望单' })
    expect(screen.getByText('加入后可在「我的」配置到价自动提醒')).toBeInTheDocument()
    fireEvent.click(addWatchlistBtn)

    expect(await screen.findByText('已在自选 ✓')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '前往配置哨兵' })).toHaveAttribute('href', '/me')
    expect(screen.getByRole('button', { name: '移出自选' })).toBeInTheDocument()
    expect(postWatchlistCalled).toBe(true)
    expect(putWatchlistCalled).toBe(false)
    expect(watchlistPayload).toEqual({
      code: '600519',
      name: '贵州茅台',
      industry: '食品饮料',
      alert_enabled: false,
    })

    fireEvent.click(screen.getByRole('tab', { name: '投资决策' }))

    const submitBtn = await screen.findByRole('button', { name: '记录决策' })
    fireEvent.change(screen.getByLabelText('投资理由'), { target: { value: '   ' } })
    fireEvent.click(submitBtn)
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写投资理由')
    expect(postCalled).toBe(false)

    fireEvent.change(screen.getByLabelText('投资理由'), {
      target: { value: '估值仍略高于安全边际，先观望等待' },
    })
    fireEvent.change(screen.getByLabelText('否证条件'), { target: { value: '   ' } })
    fireEvent.click(submitBtn)
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写否证条件')
    expect(postCalled).toBe(false)

    fireEvent.change(screen.getByLabelText('决策动作'), { target: { value: 'pass' } })
    fireEvent.change(screen.getByLabelText('当前情绪'), { target: { value: '冷静' } })
    fireEvent.change(screen.getByLabelText('参考价格（元）'), { target: { value: '1520' } })
    fireEvent.change(screen.getByLabelText('最大可承受回撤（%）'), { target: { value: '20' } })
    fireEvent.change(screen.getByLabelText('否证条件'), {
      target: { value: '若跌破 1350 且批价企稳则重新评估买入' },
    })
    fireEvent.click(submitBtn)

    expect(await screen.findByText('估值仍略高于安全边际，先观望等待')).toBeInTheDocument()
    expect(screen.getByText('若跌破 1350 且批价企稳则重新评估买入')).toBeInTheDocument()
    expect(screen.getByText('价格 1,520.00')).toBeInTheDocument()
    expect(screen.getByText('最大回撤 20.0%')).toBeInTheDocument()
    expect(screen.getByText('情绪：冷静')).toBeInTheDocument()
    expect(createdPayload).toEqual({
      code: '600519',
      name: '贵州茅台',
      action: 'pass',
      reason: '估值仍略高于安全边际，先观望等待',
      falsify_condition: '若跌破 1350 且批价企稳则重新评估买入',
      price: 1520,
      max_drawdown: 20,
      emotion: '冷静',
      benchmark_code: '000300',
    })

    fireEvent.click(screen.getByRole('button', { name: '删除日记' }))
    await waitFor(() => {
      expect(screen.queryByText('估值仍略高于安全边际，先观望等待')).not.toBeInTheDocument()
    })
    expect(deletedEntryId).toBe(42)
  })

  it('shows 已在自选 ✓ badge, sentinel link, and supports removing from watchlist via DELETE without firing PUT/POST', async () => {
    let writeCalled = false
    let watchlistState: WatchlistItem[] = [
      {
        code: '600519',
        name: '贵州茅台',
        industry: '白酒',
        note: '长期跟踪',
        target_price: 1400,
        target_pe_percentile: 20,
        target_dividend_yield: 3.5,
        alert_enabled: true,
        added_at: '2026-11-22T00:00:00Z',
        updated_at: '2026-11-22T00:00:00Z',
      },
    ]
    let deletedCode: string | null = null

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh' && request.method === 'POST') {
        return Promise.resolve(jsonResponse(SAMPLE_TOKEN, 200))
      }
      if (url.pathname === '/api/stocks/600519' && request.method === 'GET') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (url.pathname === '/api/stocks/600519/snapshot' && request.method === 'GET') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      if (url.pathname === '/api/watchlist' && request.method === 'GET') {
        return Promise.resolve(jsonResponse(watchlistState, 200))
      }
      if (url.pathname === '/api/watchlist/600519' && request.method === 'DELETE') {
        deletedCode = '600519'
        watchlistState = []
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (url.pathname === '/api/journal' && request.method === 'GET') {
        return Promise.resolve(jsonResponse([], 200))
      }
      if (
        url.pathname === '/api/watchlist' &&
        (request.method === 'PUT' || request.method === 'POST')
      ) {
        writeCalled = true
        return Promise.resolve(jsonResponse({ detail: 'unexpected write' }, 500))
      }
      return Promise.resolve(
        jsonResponse({ detail: `Unhandled ${request.method} ${url.pathname}` }, 500),
      )
    })

    renderStockPage('/stock/600519')

    expect(await screen.findByText('已在自选 ✓')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '前往配置哨兵' })).toHaveAttribute('href', '/me')
    expect(screen.queryByRole('button', { name: '加入自选愿望单' })).not.toBeInTheDocument()
    expect(writeCalled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '移出自选' }))
    expect(await screen.findByRole('button', { name: '加入自选愿望单' })).toBeInTheDocument()
    expect(deletedCode).toBe('600519')
  })

  it('uses quality polarity for ScoreRing and fundamental metrics instead of price up/down colors', async () => {
    const { container: ringHigh } = render(
      <ScoreRing score={89} toneMode="quality" label="RADAR" />,
    )
    expect(ringHigh.querySelectorAll('circle')[0]).toHaveAttribute('stroke', 'var(--line-soft)')
    expect(ringHigh.querySelectorAll('circle')[1]).toHaveAttribute('stroke', 'var(--accent)')

    const { container: ringMid } = render(<ScoreRing score={55} toneMode="quality" label="RADAR" />)
    expect(ringMid.querySelectorAll('circle')[1]).toHaveAttribute('stroke', 'var(--electric)')

    const { container: ringLow } = render(<ScoreRing score={30} toneMode="quality" label="RADAR" />)
    expect(ringLow.querySelectorAll('circle')[1]).toHaveAttribute('stroke', 'var(--amber)')

    const { container: ringHeat } = render(<ScoreRing score={89} label="TEMP" />)
    expect(ringHeat.querySelectorAll('circle')[1]).toHaveAttribute('stroke', 'var(--rose)')
    cleanup()

    const oppositeSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      valuation: {
        ...SAMPLE_SNAPSHOT.valuation,
        graham_margin_pct: 18.5,
      },
      reverse_dcf: {
        ...SAMPLE_SNAPSHOT.reverse_dcf,
        implied_vs_history_gap_pct: 7.2,
      },
      shareholder_return: {
        ...SAMPLE_SNAPSHOT.shareholder_return,
        net_return_yuan: -1.2e10,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(oppositeSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const view = renderStockPage('/stock/600519')
    expect(await screen.findByRole('img', { name: 'RADAR' })).toBeInTheDocument()
    const radarRing = screen.getByRole('img', { name: 'RADAR' })
    expect(radarRing.querySelectorAll('circle')[1]).toHaveAttribute('stroke', 'var(--accent)')

    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    const grahamMetric = (await screen.findByText('1,380.50')).closest('.metric-value')
    expect(grahamMetric).toHaveClass('tone-good')
    const gapMetric = screen.getByText('+7.20%').closest('.metric-value')
    expect(gapMetric).toHaveClass('tone-bad')

    fireEvent.click(screen.getByRole('tab', { name: '治理' }))
    const netReturnMetric = (await screen.findByText('-120.00 亿元')).closest('.metric-value')
    expect(netReturnMetric).toHaveClass('tone-bad')
    view.unmount()
  })

  it('submits structured falsify_rules with emotion chip, resets builder, and renders time-capsule pills', async () => {
    let journalState: JournalEntryItem[] = [
      {
        id: 1,
        code: '600519',
        name: '贵州茅台',
        action: 'add',
        reason: '自定义规则历史验证',
        falsify_condition: '净现金覆盖下降',
        falsify_rules: [{ metric: 'custom_ratio', op: 'lt', value: 1.5, periods: 2 }],
        max_drawdown: null,
        emotion: '冷静',
        price: 1480,
        benchmark_code: '000300',
        benchmark_price: 3900,
        snapshot: {
          as_of: '2026-11-01',
          close: 1480,
          pe_ttm: 21.8,
          pe_percentile_10y: 22.4,
          total_score: 88,
          benchmark_code: '000300',
          benchmark_price: 3900,
        },
        created_at: '2026-11-01T10:00:00Z',
      },
    ]
    let capturedCreate: JournalCreate | null = null

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh' && request.method === 'POST') {
        return jsonResponse(SAMPLE_TOKEN, 200)
      }
      if (url.pathname === '/api/stocks/600519' && request.method === 'GET') {
        return jsonResponse(SAMPLE_STOCK, 200)
      }
      if (url.pathname === '/api/stocks/600519/snapshot' && request.method === 'GET') {
        return jsonResponse(SAMPLE_SNAPSHOT, 200)
      }
      if (url.pathname === '/api/watchlist' && request.method === 'GET') {
        return jsonResponse([], 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'GET') {
        return jsonResponse(journalState, 200)
      }
      if (url.pathname === '/api/ai/preferences' && request.method === 'GET') {
        return jsonResponse(SAMPLE_AI_PREFS, 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'POST') {
        const body = parseJournalCreate(await request.clone().text())
        capturedCreate = body
        const created: JournalEntryItem = {
          id: 99,
          code: body.code,
          name: body.name ?? null,
          action: body.action,
          reason: body.reason,
          falsify_condition: body.falsify_condition,
          falsify_rules: body.falsify_rules ?? null,
          max_drawdown: body.max_drawdown ?? null,
          emotion: body.emotion ?? null,
          price: body.price ?? null,
          benchmark_code: body.benchmark_code,
          benchmark_price: 3950.25,
          snapshot: {
            as_of: '2026-11-20',
            close: 1520,
            pe_ttm: 22.1,
            pe_percentile_10y: 26.5,
            total_score: 89,
            benchmark_code: '000300',
            benchmark_price: 3950.25,
            benchmark_as_of: '2026-11-21',
          },
          created_at: '2026-11-22T12:00:00Z',
        }
        journalState = [created, ...journalState]
        return jsonResponse(created, 201)
      }
      return jsonResponse({ detail: `Unhandled ${request.method} ${url.pathname}` }, 500)
    })

    renderStockPage('/stock/600519')
    fireEvent.click(await screen.findByRole('tab', { name: '投资决策' }))

    expect(await screen.findByText('时间胶囊将自动留存：')).toBeInTheDocument()
    expect(
      screen.getByText(/股价 1,520\.00 · PE\(TTM\) 22\.10 · 股息率 3\.45% · 雷达评分 89\/100/),
    ).toBeInTheDocument()

    expect(await screen.findByText('规则：custom_ratio < 1.5（连续 2 期）')).toBeInTheDocument()
    expect(screen.getByText('快照 PE 21.80')).toBeInTheDocument()
    expect(screen.getByText('分位 22.4%')).toBeInTheDocument()
    expect(screen.getByText('评分 88')).toBeInTheDocument()
    expect(screen.getByText('沪深300 3,900.00')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '乐观' }))
    expect(screen.getByLabelText('当前情绪')).toHaveValue('乐观')

    fireEvent.change(screen.getByLabelText('投资理由'), {
      target: { value: '高 ROE 现金牛折价窗口买入' },
    })
    fireEvent.change(screen.getByLabelText('否证条件'), {
      target: { value: '出现 CT 红灯或估值极端过热时证伪' },
    })

    fireEvent.click(screen.getByRole('button', { name: '+ CT红灯≥1' }))
    fireEvent.click(screen.getByRole('button', { name: '+ PE分位≥85%' }))
    fireEvent.click(screen.getByRole('button', { name: '+ ROE<12%' }))
    fireEvent.click(screen.getByRole('button', { name: '+ 自定义规则' }))

    expect(screen.getByLabelText('规则 1 连续期数')).toBeDisabled()
    expect(screen.getByLabelText('规则 1 连续期数')).toHaveValue(1)
    expect(screen.getByLabelText('规则 2 连续期数')).toBeDisabled()
    expect(screen.getByLabelText('规则 2 连续期数')).toHaveValue(1)
    expect(screen.getByLabelText('规则 3 连续期数')).not.toBeDisabled()
    expect(screen.getAllByText('当期快照指标按最新 1 期判定')).toHaveLength(3)

    // Multi-period annual metric retains user periods, while switching back to a scalar metric locks periods=1.
    fireEvent.change(screen.getByLabelText('规则 4 指标'), { target: { value: 'roe_pct' } })
    fireEvent.change(screen.getByLabelText('规则 4 连续期数'), { target: { value: '3' } })
    expect(screen.getByLabelText('规则 4 连续期数')).toHaveValue(3)
    fireEvent.change(screen.getByLabelText('规则 4 指标'), { target: { value: 'pe_ttm' } })
    expect(screen.getByLabelText('规则 4 连续期数')).toBeDisabled()
    expect(screen.getByLabelText('规则 4 连续期数')).toHaveValue(1)

    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写第 4 条否证规则的阈值')
    expect(capturedCreate).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '移除规则 4' }))
    fireEvent.change(screen.getByLabelText('规则 3 连续期数'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))

    expect(await screen.findByRole('button', { name: '跳过质询，直接提交' })).toBeInTheDocument()
    expect(capturedCreate).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '跳过质询，直接提交' }))

    expect(await screen.findByText('高 ROE 现金牛折价窗口买入')).toBeInTheDocument()
    expect(capturedCreate).toEqual({
      code: '600519',
      name: '贵州茅台',
      action: 'buy',
      reason: '高 ROE 现金牛折价窗口买入',
      falsify_condition: '出现 CT 红灯或估值极端过热时证伪',
      price: null,
      max_drawdown: null,
      emotion: '乐观',
      benchmark_code: '000300',
      falsify_rules: [
        { metric: 'ct_red_count', op: 'gte', value: 1, periods: 1 },
        { metric: 'pe_percentile_10y', op: 'gte', value: 85, periods: 1 },
        { metric: 'roe_pct', op: 'lt', value: 12, periods: 2 },
      ],
    })

    expect(screen.getByText('规则：CT红灯数 ≥ 1（连续 1 期）')).toBeInTheDocument()
    expect(screen.getByText('规则：10年PE分位 ≥ 85（连续 1 期）')).toBeInTheDocument()
    expect(screen.getByText('规则：ROE < 12（连续 2 期）')).toBeInTheDocument()
    expect(screen.getByText('快照 PE 22.10')).toBeInTheDocument()
    expect(screen.getByText('分位 26.5%')).toBeInTheDocument()
    expect(screen.getByText('评分 89')).toBeInTheDocument()
    expect(screen.getByText('沪深300 3,950.25 (2026-11-21)')).toBeInTheDocument()
    expect(screen.getByText(/0\/5/)).toBeInTheDocument()
  })

  it('runs pre-trade Devils Advocate gate, adopts suggested falsify rule, syncs quota, and gates edited drafts', async () => {
    let journalState: JournalEntryItem[] = []
    let prefsGetCount = 0
    const daRequests: DevilsAdvocateRequest[] = []
    const journalCreates: JournalCreate[] = []

    const daResponse: DevilsAdvocateResponse = {
      code: '600519',
      stock_name: '贵州茅台',
      as_of: '2026-11-20',
      mode: 'deterministic_fallback',
      fallback_reason: '外部模型超时，已自动回退规则引擎',
      challenges: [
        {
          index: 1,
          title: '估值与逆向隐含增速约束',
          thesis: '当前 PE 仍高于绝对深度折价区间，需核查长期现金流增速。',
          cited_facts: [
            { label: 'PE(TTM)', value_text: '22.10', source_section: 'valuation' },
            { label: '隐含FCF增速', value_text: '+8.42%', source_section: 'reverse_dcf' },
          ],
          suggested_falsify_rule: {
            metric: 'roe',
            op: 'lt',
            value: 12,
            periods: 2,
          },
        },
        {
          index: 2,
          title: '渠道库存与两金增速背离',
          thesis: '存货增速略高于营收增速，需持续跟踪批价与去库节奏。',
          cited_facts: [
            { label: '增速差', value_text: '+4.2%', source_section: 'financial_ct' },
            { label: '综合评分', value_text: '89', source_section: 'radar' },
          ],
          suggested_falsify_rule: {
            metric: 'ocf_to_profit_5y_pct',
            op: 'lt',
            value: 80,
            periods: 1,
          },
        },
        {
          index: 3,
          title: '宏观商务消费需求扰动',
          thesis: '高端消费对宏观景气存在滞后弹性。',
          cited_facts: [],
          suggested_falsify_rule: null,
        },
      ],
      quota: {
        ...SAMPLE_AI_PREFS.quota,
        used_today: 2,
        remaining_today: 3,
      },
      compliance_notice: '合规提示：反方质询基于已同步财报快照生成，仅供投资复盘，不构成买卖建议。',
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh' && request.method === 'POST') {
        return jsonResponse(SAMPLE_TOKEN, 200)
      }
      if (url.pathname === '/api/stocks/600519' && request.method === 'GET') {
        return jsonResponse(SAMPLE_STOCK, 200)
      }
      if (url.pathname === '/api/stocks/600519/snapshot' && request.method === 'GET') {
        return jsonResponse(SAMPLE_SNAPSHOT, 200)
      }
      if (url.pathname === '/api/watchlist' && request.method === 'GET') {
        return jsonResponse([], 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'GET') {
        return jsonResponse(journalState, 200)
      }
      if (url.pathname === '/api/ai/preferences' && request.method === 'GET') {
        prefsGetCount += 1
        return jsonResponse(SAMPLE_AI_PREFS, 200)
      }
      if (url.pathname === '/api/ai/devils-advocate' && request.method === 'POST') {
        daRequests.push(parseDevilsAdvocateRequest(await request.clone().text()))
        return jsonResponse(daResponse, 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'POST') {
        const body = parseJournalCreate(await request.clone().text())
        journalCreates.push(body)
        const created: JournalEntryItem = {
          id: 88,
          code: body.code,
          name: body.name ?? null,
          action: body.action,
          reason: body.reason,
          falsify_condition: body.falsify_condition,
          falsify_rules: body.falsify_rules ?? null,
          max_drawdown: body.max_drawdown ?? null,
          emotion: body.emotion ?? null,
          price: body.price ?? null,
          benchmark_code: body.benchmark_code,
          benchmark_price: 3950,
          created_at: '2026-11-22T12:30:00Z',
        }
        journalState = [created, ...journalState]
        return jsonResponse(created, 201)
      }
      return jsonResponse({ detail: `Unhandled ${request.method} ${url.pathname}` }, 500)
    })

    renderStockPage('/stock/600519')
    fireEvent.click(await screen.findByRole('tab', { name: '投资决策' }))

    expect(await screen.findByText('买入前反方质询 · 理性安检门')).toBeInTheDocument()
    expect(await screen.findByText('今日 AI 额度剩余 4/5')).toBeInTheDocument()

    // Non-buy/add actions hide the gate; buy/add show it.
    fireEvent.change(screen.getByLabelText('决策动作'), { target: { value: 'sell' } })
    expect(screen.queryByText('买入前反方质询 · 理性安检门')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('决策动作'), { target: { value: 'buy' } })
    expect(screen.getByText('买入前反方质询 · 理性安检门')).toBeInTheDocument()

    // Running DA with empty reason prompts cleanly without firing API call.
    fireEvent.click(screen.getByRole('button', { name: '运行反方质询' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '请先填写投资理由，再运行买入前反方质询',
    )
    expect(daRequests).toHaveLength(0)

    // Populate required fields and click 记录决策 without running DA -> inline confirmation gate appears.
    fireEvent.change(screen.getByLabelText('投资理由'), {
      target: { value: '现金流稳健，分红率具备吸引力' },
    })
    fireEvent.change(screen.getByLabelText('否证条件'), {
      target: { value: '待质询补充' },
    })
    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))

    const buyGateBanner = await screen.findByRole('region', { name: '买入前理性安检门确认' })
    expect(buyGateBanner).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('button', { name: '先运行反方质询' })).toHaveFocus()
    expect(journalCreates).toHaveLength(0)

    // Clear falsifyCondition so adopting a suggested rule fills it automatically when empty.
    fireEvent.change(screen.getByLabelText('否证条件'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '纯规则引擎 (rule_only)' }))
    fireEvent.click(screen.getByRole('button', { name: '先运行反方质询' }))

    expect(await screen.findByText('#1 估值与逆向隐含增速约束')).toBeInTheDocument()
    expect(screen.getByText('#2 渠道库存与两金增速背离')).toBeInTheDocument()
    expect(screen.getByText('#3 宏观商务消费需求扰动')).toBeInTheDocument()
    expect(screen.getByText('PE(TTM): 22.10 · 估值')).toBeInTheDocument()
    expect(screen.getByText('隐含FCF增速: +8.42% · 逆向DCF')).toBeInTheDocument()
    expect(screen.getByText('增速差: +4.2% · 财务排雷')).toBeInTheDocument()
    expect(screen.getByText('综合评分: 89 · 五维雷达')).toBeInTheDocument()
    expect(screen.getByText('规则回退 · deterministic_fallback')).toBeInTheDocument()
    expect(screen.getByText(/外部模型超时，已自动回退规则引擎/)).toBeInTheDocument()
    expect(screen.getByText(/仅供投资复盘，不构成买卖建议/)).toBeInTheDocument()

    // Quota pill synced live without a second GET /api/ai/preferences roundtrip.
    expect(screen.getByText('今日 AI 额度剩余 3/5')).toBeInTheDocument()
    expect(prefsGetCount).toBe(1)
    expect(daRequests).toEqual([
      {
        code: '600519',
        action: 'buy',
        reason: '现金流稳健，分红率具备吸引力',
        falsify_condition: '',
        mode: 'rule_only',
      },
    ])

    // Adopt suggested rule 1 (legacy 'roe' < 12 for 2 periods) -> canonicalizes to 'roe_pct' without duplicate options.
    const firstAdoptBtn = screen.getByRole('button', { name: '采纳第 1 条建议红线' })
    const secondAdoptBtn = screen.getByRole('button', { name: '采纳第 2 条建议红线' })
    fireEvent.click(firstAdoptBtn)

    expect(screen.getByLabelText('规则 1 指标')).toHaveValue('roe_pct')
    expect(screen.getAllByRole('option', { name: 'ROE (%)' })).toHaveLength(1)
    expect(screen.queryByRole('option', { name: 'ROE' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('规则 1 条件')).toHaveValue('lt')
    expect(screen.getByLabelText('规则 1 阈值')).toHaveValue(12)
    expect(screen.getByLabelText('规则 1 连续期数')).toHaveValue(2)
    expect(screen.getByLabelText('否证条件')).toHaveValue('ROE < 12%（连续 2 期）')
    expect(firstAdoptBtn).toBeDisabled()
    expect(firstAdoptBtn).toHaveTextContent('已采纳')

    // Adopting a second rule while falsifyCondition is non-empty adds the rule without overwriting existing text.
    fireEvent.click(secondAdoptBtn)
    expect(screen.getByLabelText('规则 2 指标')).toHaveValue('ocf_to_profit_5y_pct')
    expect(screen.getByLabelText('规则 2 阈值')).toHaveValue(80)
    expect(screen.getByLabelText('否证条件')).toHaveValue('ROE < 12%（连续 2 期）')
    expect(secondAdoptBtn).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '移除规则 2' }))
    expect(secondAdoptBtn).not.toBeDisabled()

    // Editing reason re-arms the buy gate; reverting back or running again clears it.
    fireEvent.change(screen.getByLabelText('投资理由'), {
      target: { value: '完全不同的新买入逻辑' },
    })
    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))
    const rearmedGateBanner = await screen.findByRole('region', { name: '买入前理性安检门确认' })
    expect(rearmedGateBanner).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('button', { name: '先运行反方质询' })).toHaveFocus()
    expect(journalCreates).toHaveLength(0)

    // Restore reviewed draft reason -> submitting logs directly without gate.
    fireEvent.change(screen.getByLabelText('投资理由'), {
      target: { value: '现金流稳健，分红率具备吸引力' },
    })
    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))

    expect(await screen.findByText('现金流稳健，分红率具备吸引力')).toBeInTheDocument()
    expect(journalCreates).toEqual([
      {
        code: '600519',
        name: '贵州茅台',
        action: 'buy',
        reason: '现金流稳健，分红率具备吸引力',
        falsify_condition: 'ROE < 12%（连续 2 期）',
        price: null,
        max_drawdown: null,
        emotion: null,
        benchmark_code: '000300',
        falsify_rules: [{ metric: 'roe_pct', op: 'lt', value: 12, periods: 2 }],
      },
    ])
  })

  it('renders MD&A Diff panel under 风险排雷 tab, fills sample snippets, clears text, and renders shifts and highlights', async () => {
    const mdaRequests: MdaDiffRequest[] = []
    let prefsGetCount = 0

    const mdaResponse: MdaDiffResponse = {
      code: '600519',
      stock_name: '贵州茅台',
      previous_period_label: '2024年报',
      current_period_label: '2025年报',
      mode: 'deterministic',
      summary:
        '共识别文本变更 2 处（新增 1 处、删除 0 处、修改 1 处），其中高敏感会计/风险提示 1 处。',
      metric_shifts: [
        {
          metric_label: '毛利率变化',
          previous_text: '2024年 91.80%',
          current_text: '2025年 86.10%',
          delta_text: '-5.70 个百分点',
          severity: 'red',
          interpretation: '毛利率大幅下滑，可能存在价格竞争加剧或产品结构承压。',
        },
      ],
      text_highlights: [
        {
          change_type: 'modified',
          category: '会计政策与审计口径变更',
          previous_excerpt: '前五大客户营收占比为 28.5%，渠道库存周转天数保持在 35 天健康区间。',
          current_excerpt: '渠道库存承压，本期针对部分长账龄应收款调整坏账准备计提比例并计提减值。',
          signal_tags: ['口径:坏账准备', '风险:计提减值'],
          severity: 'red',
        },
      ],
      quota: {
        ...SAMPLE_AI_PREFS.quota,
        byok_active: true,
      },
      compliance_notice: '合规提示：MD&A 差异仅作研究辅助，不构成任何证券投资建议。',
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh' && request.method === 'POST') {
        return jsonResponse(SAMPLE_TOKEN, 200)
      }
      if (url.pathname === '/api/stocks/600519' && request.method === 'GET') {
        return jsonResponse(SAMPLE_STOCK, 200)
      }
      if (url.pathname === '/api/stocks/600519/snapshot' && request.method === 'GET') {
        return jsonResponse(SAMPLE_SNAPSHOT, 200)
      }
      if (url.pathname === '/api/watchlist' && request.method === 'GET') {
        return jsonResponse([], 200)
      }
      if (url.pathname === '/api/ai/preferences' && request.method === 'GET') {
        prefsGetCount += 1
        return jsonResponse(SAMPLE_AI_PREFS, 200)
      }
      if (url.pathname === '/api/ai/mda-diff' && request.method === 'POST') {
        mdaRequests.push(parseMdaDiffRequest(await request.clone().text()))
        return jsonResponse(mdaResponse, 200)
      }
      return jsonResponse({ detail: `Unhandled ${request.method} ${url.pathname}` }, 500)
    })

    renderStockPage('/stock/600519')
    fireEvent.click(await screen.findByRole('tab', { name: '风险排雷' }))

    expect(await screen.findByText('年报 MD&A 口径变化对比器 · 贵州茅台')).toBeInTheDocument()
    expect(await screen.findByText('今日 AI 额度剩余 4/5')).toBeInTheDocument()

    // Quick-fill sample -> clear -> quick-fill again -> toggle rule_only -> submit.
    fireEvent.click(screen.getByRole('button', { name: '填入年报对比样例' }))
    expect(screen.getByLabelText('上期报告标签')).toHaveValue('2024年报')
    expect(screen.getByLabelText('本期报告标签')).toHaveValue('2025年报')
    expect(screen.getByLabelText('上期管理层讨论与分析原文')).not.toHaveValue('')
    expect(screen.getByLabelText('本期管理层讨论与分析原文')).not.toHaveValue('')

    fireEvent.click(screen.getByRole('button', { name: '清空文本' }))
    expect(screen.getByLabelText('上期管理层讨论与分析原文')).toHaveValue('')
    expect(screen.getByLabelText('本期管理层讨论与分析原文')).toHaveValue('')

    fireEvent.click(screen.getByRole('button', { name: '填入年报对比样例' }))
    fireEvent.click(screen.getByRole('button', { name: '纯规则引擎 (rule_only)' }))
    fireEvent.click(screen.getByRole('button', { name: '运行 MD&A 口径对比' }))

    expect(await screen.findByText('对比结论摘要')).toBeInTheDocument()
    expect(screen.getByText(/共识别文本变更 2 处/)).toBeInTheDocument()
    expect(screen.getByText('规则引擎 · deterministic')).toBeInTheDocument()
    expect(screen.getByText('毛利率变化')).toBeInTheDocument()
    expect(screen.getByText('变化：-5.70 个百分点')).toBeInTheDocument()
    expect(screen.getByText('会计政策与审计口径变更')).toBeInTheDocument()
    expect(screen.getByText('修改 · modified')).toBeInTheDocument()
    expect(screen.getByText('口径:坏账准备')).toBeInTheDocument()
    expect(screen.getByText('风险:计提减值')).toBeInTheDocument()
    expect(screen.getByText(/MD&A 差异仅作研究辅助/)).toBeInTheDocument()
    expect(screen.getByText('BYOK 已启用')).toBeInTheDocument()
    expect(prefsGetCount).toBe(1)
    expect(mdaRequests).toHaveLength(1)
    expect(mdaRequests[0]?.mode).toBe('rule_only')
    expect(mdaRequests[0]?.previous_period_label).toBe('2024年报')
    expect(mdaRequests[0]?.current_period_label).toBe('2025年报')
  })

  it('preserves DA and MD&A Diff results across tab switches while unmounting inactive tabs, and clears MD&A cache on 清空文本', async () => {
    let daCalls = 0
    let mdaCalls = 0

    const daResponse: DevilsAdvocateResponse = {
      code: '600519',
      stock_name: '贵州茅台',
      as_of: '2026-11-20',
      mode: 'deterministic',
      fallback_reason: null,
      challenges: [
        {
          index: 1,
          title: '跨Tab保留的质询项',
          thesis: '切换 tab 后仍应保留此条质询。',
          cited_facts: [],
          suggested_falsify_rule: null,
        },
      ],
      quota: SAMPLE_AI_PREFS.quota,
      compliance_notice: '仅供研究复盘，不构成投资建议。',
    }
    const mdaResponse: MdaDiffResponse = {
      code: '600519',
      stock_name: '贵州茅台',
      previous_period_label: '2024年报',
      current_period_label: '2025年报',
      mode: 'deterministic',
      fallback_reason: null,
      summary: '跨Tab保留的MD&A对比摘要。',
      metric_shifts: [],
      text_highlights: [],
      quota: SAMPLE_AI_PREFS.quota,
      compliance_notice: '仅供研究复盘，不构成投资建议。',
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse(SAMPLE_TOKEN, 200))
      }
      if (url.pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (url.pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      if (url.pathname === '/api/watchlist') {
        return Promise.resolve(jsonResponse([], 200))
      }
      if (url.pathname === '/api/journal') {
        return Promise.resolve(jsonResponse([], 200))
      }
      if (url.pathname === '/api/ai/preferences') {
        return Promise.resolve(jsonResponse(SAMPLE_AI_PREFS, 200))
      }
      if (url.pathname === '/api/ai/devils-advocate') {
        daCalls += 1
        return Promise.resolve(jsonResponse(daResponse, 200))
      }
      if (url.pathname === '/api/ai/mda-diff') {
        mdaCalls += 1
        return Promise.resolve(jsonResponse(mdaResponse, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${url.pathname}` }, 500))
    })

    renderStockPage('/stock/600519')

    fireEvent.click(await screen.findByRole('tab', { name: '投资决策' }))
    fireEvent.change(await screen.findByLabelText('投资理由'), {
      target: { value: '护城河深厚，分红率高' },
    })
    fireEvent.click(screen.getByRole('button', { name: '运行反方质询' }))
    expect(await screen.findByText('#1 跨Tab保留的质询项')).toBeInTheDocument()

    // Switch to 风险排雷 -> Decision tab unmounts cleanly, MD&A Diff runs.
    fireEvent.click(screen.getByRole('tab', { name: '风险排雷' }))
    expect(screen.queryByText('#1 跨Tab保留的质询项')).not.toBeInTheDocument()

    fireEvent.click(await screen.findByRole('button', { name: '填入年报对比样例' }))
    fireEvent.click(screen.getByRole('button', { name: '运行 MD&A 口径对比' }))
    expect(await screen.findByText('跨Tab保留的MD&A对比摘要。')).toBeInTheDocument()

    // Switch to 估值 -> Risks tab unmounts cleanly.
    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    expect(screen.queryByText('跨Tab保留的MD&A对比摘要。')).not.toBeInTheDocument()

    // Switch back to 投资决策 -> cached DA result renders immediately with 0 extra POSTs.
    fireEvent.click(screen.getByRole('tab', { name: '投资决策' }))
    expect(await screen.findByText('#1 跨Tab保留的质询项')).toBeInTheDocument()
    expect(daCalls).toBe(1)

    // Switch back to 风险排雷 -> cached MD&A Diff renders immediately with 0 extra POSTs, then 清空文本 clears it.
    fireEvent.click(screen.getByRole('tab', { name: '风险排雷' }))
    expect(await screen.findByText('跨Tab保留的MD&A对比摘要。')).toBeInTheDocument()
    expect(mdaCalls).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: '清空文本' }))
    await waitFor(() => {
      expect(screen.queryByText('跨Tab保留的MD&A对比摘要。')).not.toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    fireEvent.click(screen.getByRole('tab', { name: '风险排雷' }))
    expect(screen.queryByText('跨Tab保留的MD&A对比摘要。')).not.toBeInTheDocument()
  })

  it('unlocks MD&A Diff for unsynced stocks with strict blank-text validation, single-text warning, and fallback_reason', async () => {
    const unsyncedDetail: StockDetail = {
      ...SAMPLE_STOCK,
      code: '000999',
      name: '*ST样本',
      exchange: 'SZ',
      is_st: true,
      snapshot_available: false,
    }
    const mdaRequests: MdaDiffRequest[] = []

    const fallbackMdaResponse: MdaDiffResponse = {
      code: '000999',
      stock_name: '*ST样本',
      previous_period_label: '上期年报',
      current_period_label: '本期年报',
      mode: 'deterministic_fallback',
      fallback_reason: '模型输出未通过事实校验，已自动切回纯规则差异引擎',
      summary: '识别到 1 处风险提示变化。',
      metric_shifts: [],
      text_highlights: [],
      quota: SAMPLE_AI_PREFS.quota,
      compliance_notice: '仅供研究复盘，不构成投资建议。',
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh') {
        return jsonResponse(SAMPLE_TOKEN, 200)
      }
      if (url.pathname === '/api/stocks/000999') {
        return jsonResponse(unsyncedDetail, 200)
      }
      if (url.pathname === '/api/stocks/000999/sync') {
        return jsonResponse({ detail: '该标的缺少连续年报数据' }, 503)
      }
      if (url.pathname === '/api/stocks/screener') {
        return jsonResponse({ total_synced: 0, filtered_count: 0, industries: [], items: [] }, 200)
      }
      if (url.pathname === '/api/watchlist') {
        return jsonResponse([], 200)
      }
      if (url.pathname === '/api/ai/preferences') {
        return jsonResponse(SAMPLE_AI_PREFS, 200)
      }
      if (url.pathname === '/api/ai/mda-diff' && request.method === 'POST') {
        mdaRequests.push(parseMdaDiffRequest(await request.clone().text()))
        return jsonResponse(fallbackMdaResponse, 200)
      }
      return jsonResponse({ detail: `Unhandled ${url.pathname}` }, 500)
    })

    renderStockPage('/stock/000999')
    fireEvent.click(await screen.findByRole('tab', { name: '风险排雷' }))

    expect(await screen.findByText('深度分析快照加载失败')).toBeInTheDocument()
    expect(screen.getByText('该标的缺少连续年报数据')).toBeInTheDocument()
    expect(screen.getByText('年报 MD&A 口径变化对比器 · *ST样本')).toBeInTheDocument()
    expect(
      screen.getByText(/尚未同步结构化财报快照，请粘贴两期年报原文进行对比/),
    ).toBeInTheDocument()

    // Blank submission is blocked without calling API.
    fireEvent.click(screen.getByRole('button', { name: '运行 MD&A 口径对比' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '该标的尚未同步结构化财报快照，请粘贴两期年报原文后再运行对比',
    )
    expect(mdaRequests).toHaveLength(0)

    // Filling only one textarea warns clearly.
    fireEvent.change(screen.getByLabelText('上期管理层讨论与分析原文'), {
      target: { value: '上期业务正常推进。' },
    })
    expect(screen.getByRole('status')).toHaveTextContent(/全部条款将被标记为“已删除”/)

    // Filling current textarea clears warning and allows submission, rendering fallback_reason.
    fireEvent.change(screen.getByLabelText('本期管理层讨论与分析原文'), {
      target: { value: '本期应收账款坏账准备计提比例上调。' },
    })
    fireEvent.click(screen.getByRole('button', { name: '运行 MD&A 口径对比' }))

    expect(await screen.findByText('识别到 1 处风险提示变化。')).toBeInTheDocument()
    expect(
      screen.getByText('已回退规则引擎：模型输出未通过事实校验，已自动切回纯规则差异引擎'),
    ).toBeInTheDocument()
    expect(mdaRequests).toHaveLength(1)
  })

  it('protects LLM quota on blank MD&A text for synced stocks, recovers from 429 on both AI tools, enforces rules bounds/cap, and shows prefer_rule_only notice', async () => {
    let prefsState: AiPreferences = {
      ...SAMPLE_AI_PREFS,
      prefer_rule_only: true,
    }
    let daAttempt = 0
    let mdaAttempt = 0
    let resolvePendingDa!: (res: Response) => void
    const pendingDa = new Promise<Response>((resolve) => {
      resolvePendingDa = resolve
    })
    const daRequests: DevilsAdvocateRequest[] = []
    const mdaRequests: MdaDiffRequest[] = []
    const journalCreates: JournalCreate[] = []

    const daFallbackChallengeResponse: DevilsAdvocateResponse = {
      code: '600519',
      stock_name: '贵州茅台',
      as_of: '2026-11-20',
      mode: 'deterministic',
      fallback_reason: null,
      challenges: [
        {
          index: 1,
          title: 'PB分位过高提醒',
          thesis: '估值高于历史均值区间。',
          cited_facts: [],
          suggested_falsify_rule: {
            metric: 'pb_percentile',
            op: 'gte',
            value: 85,
            periods: 3,
          },
        },
        {
          index: 2,
          title: '现金流保障提示',
          thesis: '关注净现比持续性。',
          cited_facts: [],
          suggested_falsify_rule: {
            metric: 'ocf_to_profit_5y_pct',
            op: 'lt',
            value: 80,
            periods: 1,
          },
        },
      ],
      quota: {
        ...SAMPLE_AI_PREFS.quota,
        used_today: 5,
        remaining_today: 0,
      },
      compliance_notice: '仅供研究复盘，不构成投资建议。',
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = asRequest(input)
      const url = new URL(request.url)

      if (url.pathname === '/api/auth/refresh') {
        return jsonResponse(SAMPLE_TOKEN, 200)
      }
      if (url.pathname === '/api/stocks/600519') {
        return jsonResponse(SAMPLE_STOCK, 200)
      }
      if (url.pathname === '/api/stocks/600519/snapshot') {
        return jsonResponse(SAMPLE_SNAPSHOT, 200)
      }
      if (url.pathname === '/api/watchlist') {
        return jsonResponse([], 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'GET') {
        return jsonResponse([], 200)
      }
      if (url.pathname === '/api/journal' && request.method === 'POST') {
        const body = parseJournalCreate(await request.clone().text())
        journalCreates.push(body)
        return jsonResponse(
          {
            id: 77,
            code: body.code,
            name: body.name ?? null,
            action: body.action,
            reason: body.reason,
            falsify_condition: body.falsify_condition,
            falsify_rules: body.falsify_rules ?? null,
            max_drawdown: body.max_drawdown ?? null,
            emotion: body.emotion ?? null,
            price: body.price ?? null,
            benchmark_code: body.benchmark_code,
            benchmark_price: null,
            created_at: '2026-11-22T12:00:00Z',
          },
          201,
        )
      }
      if (url.pathname === '/api/ai/preferences') {
        return jsonResponse(prefsState, 200)
      }
      if (url.pathname === '/api/ai/mda-diff' && request.method === 'POST') {
        const body = parseMdaDiffRequest(await request.clone().text())
        mdaRequests.push(body)
        mdaAttempt += 1
        if (mdaAttempt === 2) {
          prefsState = {
            ...prefsState,
            quota: { ...prefsState.quota, used_today: 5, remaining_today: 0 },
          }
          return jsonResponse({ detail: '今日平台 AI 额度已用完（5/5）' }, 429)
        }
        return jsonResponse(
          {
            code: '600519',
            stock_name: '贵州茅台',
            previous_period_label: body.previous_period_label,
            current_period_label: body.current_period_label,
            mode: 'deterministic',
            fallback_reason: null,
            summary: '纯规则对比完成。',
            metric_shifts: [],
            text_highlights: [],
            quota: prefsState.quota,
            compliance_notice: '仅供研究复盘，不构成投资建议。',
          } satisfies MdaDiffResponse,
          200,
        )
      }
      if (url.pathname === '/api/ai/devils-advocate' && request.method === 'POST') {
        const body = parseDevilsAdvocateRequest(await request.clone().text())
        daRequests.push(body)
        daAttempt += 1
        if (daAttempt <= 2) {
          prefsState = {
            ...prefsState,
            quota: { ...prefsState.quota, used_today: 5, remaining_today: 0 },
          }
          return jsonResponse({ detail: '今日平台 AI 额度已用完（5/5）' }, 429)
        }
        if (daAttempt === 3) {
          return pendingDa
        }
        return jsonResponse(daFallbackChallengeResponse, 200)
      }
      return jsonResponse({ detail: `Unhandled ${request.method} ${url.pathname}` }, 500)
    })

    renderStockPage('/stock/600519')

    // Check prefer_rule_only notice and blank-text auto-rule_only quota protection in MD&A Diff.
    fireEvent.click(await screen.findByRole('tab', { name: '风险排雷' }))
    expect(
      await screen.findByText('全局偏好已设为仅纯规则，当前免费零消耗运行'),
    ).toBeInTheDocument()

    // Override mode to auto while leaving both textareas blank -> still forces mode: 'rule_only'.
    fireEvent.click(screen.getByRole('button', { name: '智能推演 (auto)' }))
    fireEvent.click(screen.getByRole('button', { name: '运行 MD&A 口径对比' }))
    expect(await screen.findByText('纯规则对比完成。')).toBeInTheDocument()
    expect(
      screen.getByText('当前由本地确定性规则引擎生成（零 AI 额度消耗，免费使用）'),
    ).toBeInTheDocument()
    expect(mdaRequests[0]?.mode).toBe('rule_only')
    expect(screen.getByText(/不消耗每日 AI 额度/)).toBeInTheDocument()

    // Fill text in auto mode -> 429 triggers quota refresh + error reset on edit + 1-click switch to rule_only & retry.
    fireEvent.change(screen.getByLabelText('上期管理层讨论与分析原文'), {
      target: { value: '上期原文内容' },
    })
    fireEvent.change(screen.getByLabelText('本期管理层讨论与分析原文'), {
      target: { value: '本期原文内容' },
    })
    fireEvent.click(screen.getByRole('button', { name: '运行 MD&A 口径对比' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('今日平台 AI 额度已用完（5/5）')
    expect(await screen.findByText('今日 AI 额度剩余 0/5')).toBeInTheDocument()

    // Editing input clears stale MD&A error, then re-triggering 429 and using 1-click retry recovers.
    fireEvent.change(screen.getByLabelText('本期管理层讨论与分析原文'), {
      target: { value: '本期原文内容补充' },
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    mdaAttempt = 1
    fireEvent.click(screen.getByRole('button', { name: '运行 MD&A 口径对比' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('今日平台 AI 额度已用完（5/5）')

    fireEvent.click(screen.getByRole('button', { name: '切换纯规则引擎并重试' }))
    expect(await screen.findByText('纯规则对比完成。')).toBeInTheDocument()
    expect(mdaRequests[3]?.mode).toBe('rule_only')

    // Switch to 投资决策 -> check prefer_rule_only notice, buy-gate + 429 recovery + pending disable + bounds + cap hint.
    fireEvent.click(screen.getByRole('tab', { name: '投资决策' }))
    expect(
      await screen.findByText('全局偏好已设为仅纯规则，当前免费零消耗运行'),
    ).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('投资理由'), {
      target: { value: '测试买入前理性安检门并发与429恢复' },
    })
    fireEvent.change(screen.getByLabelText('否证条件'), {
      target: { value: '测试否证条件' },
    })
    fireEvent.click(screen.getByRole('button', { name: '智能推演 (auto)' }))
    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))

    expect(await screen.findByRole('region', { name: '买入前理性安检门确认' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '先运行反方质询' }))

    // On 429: buy gate stays open; editing reason clears stale DA error cleanly.
    expect(await screen.findByRole('alert')).toHaveTextContent('今日平台 AI 额度已用完（5/5）')
    expect(screen.getByRole('region', { name: '买入前理性安检门确认' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('投资理由'), {
      target: { value: '调整后的买入理由，验证429错误清除与1-click重试' },
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))
    expect(await screen.findByRole('region', { name: '买入前理性安检门确认' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '先运行反方质询' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('今日平台 AI 额度已用完（5/5）')

    fireEvent.click(screen.getByRole('button', { name: '切换纯规则引擎并重试' }))

    // While pending, submit buttons are disabled to prevent racing onto a cleared form.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '质询运行中...' })).toBeDisabled()
    })
    expect(screen.getByRole('button', { name: '跳过质询，直接提交' })).toBeDisabled()

    resolvePendingDa(jsonResponse(daFallbackChallengeResponse, 200))

    // Non-multi-period pb_percentile renders periods=1 in preview and adopts canonical pb_percentile_10y with periods=1.
    expect(await screen.findByText('建议红线：10年PB分位 ≥ 85%（连续 1 期）')).toBeInTheDocument()
    expect(
      screen.getByText('当前由本地确定性规则引擎生成（零 AI 额度消耗，免费使用）'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '买入前理性安检门确认' })).not.toBeInTheDocument()
    expect(daRequests[2]?.mode).toBe('rule_only')

    const adoptPbBtn = screen.getByRole('button', { name: '采纳第 1 条建议红线' })
    fireEvent.click(adoptPbBtn)
    expect(screen.getByLabelText('规则 1 指标')).toHaveValue('pb_percentile_10y')
    expect(screen.getByLabelText('规则 1 连续期数')).toHaveValue(1)
    expect(screen.getByLabelText('规则 1 连续期数')).toBeDisabled()
    expect(adoptPbBtn).toBeDisabled()

    // Add 4 more rules to hit MAX_FALSIFY_RULES=5 and verify >1e12 revenue + periods=40 + inline cap hint!
    fireEvent.click(screen.getByRole('button', { name: '+ 自定义规则' }))
    fireEvent.change(screen.getByLabelText('规则 2 指标'), { target: { value: 'revenue_yuan' } })
    fireEvent.change(screen.getByLabelText('规则 2 阈值'), { target: { value: '2500000000000' } })
    fireEvent.change(screen.getByLabelText('规则 2 连续期数'), { target: { value: '40' } })
    fireEvent.click(screen.getByRole('button', { name: '+ CT红灯≥1' }))
    fireEvent.click(screen.getByRole('button', { name: '+ PE分位≥85%' }))
    fireEvent.click(screen.getByRole('button', { name: '+ ROE<12%' }))

    expect(screen.getByText('已达 5 条红线上限')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '记录决策' }))
    await waitFor(() => {
      expect(journalCreates).toHaveLength(1)
    })
    expect(journalCreates[0]?.falsify_rules?.[0]).toEqual({
      metric: 'pb_percentile_10y',
      op: 'gte',
      value: 85,
      periods: 1,
    })
    expect(journalCreates[0]?.falsify_rules?.[1]).toEqual({
      metric: 'revenue_yuan',
      op: 'gte',
      value: 2.5e12,
      periods: 40,
    })

    // Submitting journal clears cached DA results for the next decision.
    expect(screen.queryByText('#1 PB分位过高提醒')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    fireEvent.click(screen.getByRole('tab', { name: '投资决策' }))
    expect(screen.queryByText('#1 PB分位过高提醒')).not.toBeInTheDocument()
  })

  it('annotates current-year partial shareholder return series with (年内) label and YTD note', async () => {
    const partialYearSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      as_of: '2026-11-20',
      shareholder_return: {
        ...SAMPLE_SNAPSHOT.shareholder_return,
        series: [
          ...SAMPLE_SNAPSHOT.shareholder_return.series,
          {
            year: 2026,
            dividend_yuan: 3.1e10,
            repurchase_yuan: 1.5e9,
            equity_financing_yuan: 0,
            net_return_yuan: 3.25e10,
            fcf_yuan: 4.5e10,
          },
        ],
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(partialYearSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600519')
    fireEvent.click(await screen.findByRole('tab', { name: '治理' }))

    expect(
      await screen.findByText('含本年度截至目前公告的分红/回购进度，年度尚未收官'),
    ).toBeInTheDocument()
    expect(screen.getByText('2026(年内)')).toBeInTheDocument()

    const governanceChart = capturedChartOptions.get('股东净回报柱状图')
    expect(governanceChart?.xAxis).toMatchObject({
      data: ['2024', '2025', '2026(年内)'],
    })
  })

  it('updates stock chart options to LIGHT_CHART_COLORS when data-theme switches to light', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600519')
    expect(await screen.findByRole('img', { name: '五维评分雷达图' })).toBeInTheDocument()

    document.documentElement.dataset.theme = 'light'

    await waitFor(() => {
      expect(capturedChartOptions.get('五维评分雷达图')?.radar).toMatchObject({
        axisName: { color: LIGHT_CHART_COLORS.text },
        axisLine: { lineStyle: { color: LIGHT_CHART_COLORS.axisLine } },
      })
    })

    fireEvent.click(screen.getByRole('tab', { name: '财务分析' }))
    expect(await screen.findByRole('img', { name: '十年财务趋势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('十年财务趋势图')?.tooltip).toMatchObject({
      backgroundColor: LIGHT_CHART_COLORS.panel,
      borderColor: LIGHT_CHART_COLORS.axisLine,
    })
    expect(capturedChartOptions.get('十年财务趋势图')?.series).toMatchObject([
      { itemStyle: { color: LIGHT_CHART_COLORS.electric } },
      { itemStyle: { color: LIGHT_CHART_COLORS.positive } },
      { itemStyle: { color: LIGHT_CHART_COLORS.violet } },
      { itemStyle: { color: LIGHT_CHART_COLORS.amber } },
    ])

    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    expect(await screen.findByRole('img', { name: '历史估值走势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('历史估值走势图')?.tooltip).toMatchObject({
      backgroundColor: LIGHT_CHART_COLORS.panel,
      borderColor: LIGHT_CHART_COLORS.axisLine,
    })
    expect(capturedChartOptions.get('历史估值走势图')?.series).toMatchObject([
      { itemStyle: { color: LIGHT_CHART_COLORS.electric } },
      { itemStyle: { color: LIGHT_CHART_COLORS.positive } },
    ])

    fireEvent.click(screen.getByRole('tab', { name: '增长引擎' }))
    expect(await screen.findByRole('img', { name: '盈利能力与研发投入趋势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('盈利能力与研发投入趋势图')?.series).toMatchObject([
      { itemStyle: { color: LIGHT_CHART_COLORS.positive } },
      { itemStyle: { color: LIGHT_CHART_COLORS.electric } },
      { itemStyle: { color: LIGHT_CHART_COLORS.amber } },
    ])

    fireEvent.click(screen.getByRole('tab', { name: '治理' }))
    expect(await screen.findByRole('img', { name: '股东净回报柱状图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('股东净回报柱状图')?.series).toMatchObject([
      { itemStyle: { color: LIGHT_CHART_COLORS.positive } },
      { itemStyle: { color: LIGHT_CHART_COLORS.electric } },
      { itemStyle: { color: LIGHT_CHART_COLORS.negative } },
      { itemStyle: { color: LIGHT_CHART_COLORS.amber } },
    ])
  })

  it('renders 5-second workstation header without duplicate industry subtitle, exports Markdown dossier, and toggles 3D Singularity fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const createObjectUrlSpy = vi.fn(() => 'blob:mock-dossier-url')
    const revokeObjectUrlSpy = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectUrlSpy,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectUrlSpy,
      configurable: true,
      writable: true,
    })
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})

    renderStockPage('/stock/600519')

    expect(await screen.findByText('快照日期 2026-11-20 · 数据源 akshare')).toBeInTheDocument()
    expect(screen.queryByText(/申万行业：/)).not.toBeInTheDocument()
    expect(screen.getByText('申万一级')).toBeInTheDocument()
    expect(screen.getByText('食品饮料')).toBeInTheDocument()
    expect(screen.getByText('高质低估 · 击球区特征')).toBeInTheDocument()
    expect(screen.getByLabelText('核心定量速览')).toBeInTheDocument()

    const exportBtn = screen.getByRole('button', { name: '导出研报 (.md)' })
    fireEvent.click(exportBtn)
    expect(await screen.findByText('已导出 .md')).toBeInTheDocument()
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1)
    expect(anchorClickSpy).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-dossier-url')

    const markdown = formatStockDossierMarkdown(SAMPLE_STOCK, SAMPLE_SNAPSHOT)
    expect(markdown).toContain('# 贵州茅台 (600519) 定量研究简报')
    expect(markdown).toContain('高质低估 · 击球区特征')
    expect(markdown).toContain('现金流质量：90 / 100')
    expect(markdown).toContain('Reverse DCF 逆向估值反推')

    fireEvent.click(screen.getByRole('button', { name: '3D 奇点球' }))
    expect(
      await screen.findByRole('img', { name: '贵州茅台 3D 价值奇点球（静态几何降级视图）' }),
    ).toBeInTheDocument()
    expect(screen.getByText('3D 价值奇点球 · 89/100')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '2D 雷达图' }))
    expect(await screen.findByRole('img', { name: '五维评分雷达图' })).toBeInTheDocument()
  })

  it('updates Reverse DCF implied CAGR and spread live via WACC and multiple sliders and resets cleanly', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600519')
    fireEvent.click(await screen.findByRole('tab', { name: '估值' }))

    const waccSlider = await screen.findByLabelText('折现率 WACC (%)')
    const multipleSlider = screen.getByLabelText('终值倍数 (x)')
    const resetBtn = screen.getByRole('button', { name: '恢复默认参数' })
    expect(resetBtn).toBeDisabled()

    fireEvent.change(waccSlider, { target: { value: '10' } })
    fireEvent.change(multipleSlider, { target: { value: '10' } })
    expect(resetBtn).not.toBeDisabled()

    const expectedSolved = solveImpliedFcfCagrPct({
      enterpriseValueYuan: 1.725e12,
      baseFcfYuan: 8.35e10,
      discountRatePct: 10,
      terminalMultiple: 10,
    })
    expect(expectedSolved).not.toBeNull()
    const expectedText = `+${(expectedSolved ?? 0).toFixed(2)}%`
    expect(
      screen.getByText('市场隐含 10Y FCF CAGR').parentElement?.querySelector('.metric-value'),
    ).toHaveTextContent(expectedText)
    expect(screen.getByText('折现率 10.0% · 终值 10.0x')).toBeInTheDocument()
    expect(screen.getByText('+11.10%').closest('td')).toHaveClass('sensitivity-base')

    fireEvent.click(resetBtn)
    expect(resetBtn).toBeDisabled()
    expect(screen.getAllByText('+8.42%')).toHaveLength(2)
  })

  it('renders financial sector radar labels, PB-ROE estimator, and 行业不适用 CT exemptions (including legacy compatibility)', async () => {
    const bankStock: StockDetail = {
      code: '600036',
      name: '招商银行',
      exchange: 'SH',
      industry_sw1: '银行',
      industry_sw2: '股份制银行Ⅱ',
      list_date: '2002-04-09',
      is_st: false,
      is_active: true,
      snapshot_available: true,
    }

    const bankSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      code: '600036',
      name: '招商银行',
      industry_sw1: '银行',
      industry_sw2: '股份制银行Ⅱ',
      valuation: {
        ...SAMPLE_SNAPSHOT.valuation,
        close: 38.5,
        pe_ttm: 6.2,
        pe_percentile_5y: 25.0,
        pe_percentile_10y: 22.0,
        pb: 0.92,
        pb_percentile_10y: 18.0,
        dividend_yield_pct: 5.4,
        graham_number: 52.4,
        graham_margin_pct: 26.53,
      },
      moat: {
        ...SAMPLE_SNAPSHOT.moat,
        roe_5y_avg_pct: 14.2,
        roe_10y_min_pct: 12.1,
      },
      reverse_dcf: {
        solvable: false,
        note: '金融行业受存贷款净现金流波动影响，传统自由现金流贴现与净现金假设失真，建议采用 PB / ROE 与股息率估值',
        market_cap_yuan: 9.7e11,
        enterprise_value_yuan: null,
        net_cash_yuan: null,
        base_fcf_yuan: null,
        base_fcf_years: 0,
        discount_rate_pct: 9.0,
        terminal_multiple: 12.0,
        implied_fcf_cagr_pct: null,
        historical_revenue_cagr_pct: 4.5,
        implied_vs_history_gap_pct: null,
        sensitivity: [],
      },
      financial_ct: {
        overall_status: 'green',
        red_count: 0,
        yellow_count: 0,
        green_count: 3,
        checks: [
          {
            rule_id: 'dual_high_cash_debt',
            title: '存贷双高扫描',
            status: 'na',
            na_reason: 'industry_exempt',
            summary: '金融行业结构特殊 — 不适用常规存贷双高指标。',
            threshold: '金融业豁免',
            value_text: '行业不适用',
            evidences: [],
          },
          {
            rule_id: 'ocf_profit_divergence',
            title: '现金流与利润背离',
            status: 'na',
            na_reason: null,
            summary: '金融行业结构特殊 — 不适用传统净现比指标（兼容旧版快照）。',
            threshold: '金融业豁免',
            value_text: '行业不适用',
            evidences: [],
          },
          {
            rule_id: 'goodwill_overhang',
            title: '商誉减值悬顶',
            status: 'na',
            na_reason: 'missing_data',
            summary: '暂缺少商誉科目数据。',
            threshold: '商誉/归母净资产 >= 20%',
            value_text: '待补充',
            evidences: [],
          },
          {
            rule_id: 'audit_opinion',
            title: '审计意见扫描',
            status: 'green',
            summary: '历年均获标准无保留审计意见。',
            threshold: '出现非标审计意见直接红灯',
            value_text: '标准无保留意见',
            evidences: [],
          },
        ],
      },
      radar: {
        scoring_profile: 'financial',
        profitability: 84,
        moat: 86,
        balance_sheet: 78,
        cashflow_quality: 85,
        valuation_margin: 82,
        total_score: 83,
        bear_cases: ['净息差收窄周期对银行盈利增速形成约束。'],
      },
      peer_metrics: {
        ...SAMPLE_SNAPSHOT.peer_metrics,
        code: '600036',
        name: '招商银行',
        industry_sw1: '银行',
        is_financial: true,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600036') {
        return Promise.resolve(jsonResponse(bankStock, 200))
      }
      if (pathname === '/api/stocks/600036/snapshot') {
        return Promise.resolve(jsonResponse(bankSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600036')

    expect(await screen.findByRole('heading', { name: '招商银行' })).toBeInTheDocument()
    expect((await screen.findAllByText('金融业专项口径')).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('稳健高息 · 估值低分位')).toBeInTheDocument()
    expect(screen.getByText('资本与分红耐力')).toBeInTheDocument()
    expect(screen.queryByText('现金流质量')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    expect(await screen.findByText('金融业替代估值：PB-ROE 隐含长期回报参考')).toBeInTheDocument()
    expect(screen.getByText('15.43%')).toBeInTheDocument()
    expect(screen.queryByLabelText('折现率 WACC (%)')).not.toBeInTheDocument()
    expect(screen.queryByText(/对茅台/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '风险排雷' }))
    expect(await screen.findByText('2 项行业不适用')).toBeInTheDocument()
    expect(screen.getAllByText('行业不适用').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('待补充').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('能力示例预览 · 登录后使用实时个人数据')).toBeInTheDocument()

    const bankMd = formatStockDossierMarkdown(bankStock, bankSnapshot)
    expect(bankMd).toContain('资本与分红耐力：85 / 100')
    expect(bankMd).toContain('PB-ROE 隐含长期回报参考')
    expect(bankMd).toContain('[行业不适用] 存贷双高扫描')
  })

  it('expands ECharts grid top spacing on 390px mobile viewports to avoid legend overlap', async () => {
    Object.defineProperty(window, 'innerWidth', {
      value: 390,
      configurable: true,
      writable: true,
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(SAMPLE_SNAPSHOT, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600519')

    fireEvent.click(await screen.findByRole('tab', { name: '财务分析' }))
    expect(await screen.findByRole('img', { name: '十年财务趋势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('十年财务趋势图')).toMatchObject({
      grid: { top: 72 },
      legend: { itemGap: 10, itemWidth: 14 },
    })

    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    expect(await screen.findByRole('img', { name: '历史估值走势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('历史估值走势图')).toMatchObject({
      grid: { top: 72 },
    })

    fireEvent.click(screen.getByRole('tab', { name: '增长引擎' }))
    expect(await screen.findByRole('img', { name: '盈利能力与研发投入趋势图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('盈利能力与研发投入趋势图')).toMatchObject({
      grid: { top: 72 },
    })

    fireEvent.click(screen.getByRole('tab', { name: '治理' }))
    expect(await screen.findByRole('img', { name: '股东净回报柱状图' })).toBeInTheDocument()
    expect(capturedChartOptions.get('股东净回报柱状图')).toMatchObject({
      grid: { top: 72 },
    })
  })

  it('displays header quality badge, forensic caution banner, Overview forensics summary, drill-down jump CTA, and dossier forensics section', async () => {
    const youngorStock: StockDetail = {
      code: '600177',
      name: '雅戈尔',
      exchange: 'SH',
      industry_sw1: '纺织服饰',
      industry_sw2: '服装家纺',
      list_date: '1998-11-19',
      is_st: false,
      is_active: true,
      snapshot_available: true,
    }

    const youngorSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      code: '600177',
      name: '雅戈尔',
      industry_sw1: '纺织服饰',
      industry_sw2: '服装家纺',
      forensics: {
        earnings_quality_tag: 'investment_driven',
        earnings_quality_label: '盈利高度依赖对外投资',
        verdict:
          '近3年投资与公允价值变动收益占营业利润 64.2%，表内投资类资产占总资产 47.6%，需警惕投资波动掩盖主业盈利。',
        core_profit_share_3y_pct: 33.4,
        invest_profit_share_3y_pct: 64.2,
        non_recurring_share_3y_pct: 4.8,
        ocf_to_core_profit_3y_pct: 118.5,
        interest_burden_pct: 19.4,
        investment_assets_yuan: 3.85e10,
        investment_assets_ratio_pct: 47.6,
        dupont_roe_5y_avg_pct: 11.8,
        dupont_net_margin_5y_avg_pct: 23.5,
        dupont_asset_turnover_5y_avg: 0.24,
        dupont_equity_multiplier_5y_avg: 2.09,
        findings: [
          {
            finding_id: 'investment_reliance',
            title: '对外投资驱动诊断',
            status: 'red',
            headline: '盈利高度依赖对外投资',
            detail: '近3年投资与公允价值变动收益占营业利润 64.2%。',
            metric_text: '投资收益占比 64.2%',
          },
        ],
        annual_decomposition: [
          {
            year: 2025,
            revenue_yuan: 1.51e10,
            operate_profit_yuan: 3.55e9,
            core_operating_profit_yuan: 1.12e9,
            core_operating_margin_pct: 7.42,
            investment_and_fair_value_yuan: 2.28e9,
            invest_share_of_op_profit_pct: 64.2,
            subsidy_and_oneoff_yuan: 1.5e8,
            impairment_net_yuan: -6e7,
            net_profit_yuan: 3.18e9,
            deduct_net_profit_yuan: 2.98e9,
            ocf_yuan: 1.49e9,
          },
        ],
        dupont_series: [
          {
            year: 2025,
            roe_pct: 11.8,
            net_margin_pct: 21.06,
            asset_turnover: 0.24,
            equity_multiplier: 2.09,
          },
        ],
        capital_allocation: {
          window_years: 5,
          total_ocf_yuan: 1.68e10,
          total_capex_yuan: 2.9e9,
          capex_to_ocf_pct: 17.3,
          total_dividends_yuan: 1.05e10,
          total_repurchases_yuan: 5e8,
          total_equity_financing_yuan: 0,
          payout_to_ocf_pct: 65.5,
          net_debt_change_yuan: 1.2e9,
          ending_net_cash_yuan: -4.2e9,
          ending_investment_assets_yuan: 3.85e10,
          allocation_style: '盈余留存·金融资产配置型',
          summary: '近5年累计 OCF 168.00 亿元，同时保留高比例表内金融投资资产。',
        },
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600177') {
        return Promise.resolve(jsonResponse(youngorStock, 200))
      }
      if (pathname === '/api/stocks/600177/snapshot') {
        return Promise.resolve(jsonResponse(youngorSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600177')

    expect(await screen.findByRole('heading', { name: '雅戈尔' })).toBeInTheDocument()
    expect(await screen.findByText('利润含金量与表内结构速览')).toBeInTheDocument()
    const headerRow = screen.getByRole('heading', { name: '雅戈尔' }).closest('.stock-title-row')
    expect(headerRow).not.toBeNull()
    expect(headerRow).toHaveTextContent('盈利高度依赖对外投资')
    expect(headerRow?.querySelector('.quality-badge-red')).toBeInTheDocument()

    const cautionStrip = screen.getByRole('note', { name: '利润成色鉴真提示' })
    expect(cautionStrip).toHaveClass('discovery-caution-strip-red')
    expect(cautionStrip).toHaveTextContent('近3年投资与公允价值变动收益占营业利润 64.2%')

    expect(screen.getByText('主业核心占比')).toBeInTheDocument()

    const jumpBtn = screen.getByRole('button', { name: '下钻「利润真相」 →' })
    fireEvent.click(jumpBtn)

    expect(screen.getByRole('tab', { name: '利润真相' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('利润含金量深度鉴真')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '年度利润构成拆解图' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '杜邦三因子趋势图' })).toBeInTheDocument()
    expect(screen.getByText('盈余留存·金融资产配置型')).toBeInTheDocument()

    const dossier = formatStockDossierMarkdown(youngorStock, youngorSnapshot)
    expect(dossier).toContain('## 利润真相与盈利成色深度鉴真')
    expect(dossier).toContain('盈利高度依赖对外投资')
    expect(dossier).toContain('近 3 年主业核心利润占比：33.4%')
    expect(dossier).toContain('投资与公允价值占比：64.2%')
    expect(dossier).toContain('表内投资类资产占比：47.6%')
    expect(dossier).toContain('对外投资驱动诊断')
  })

  it('exempts financial_special banks from caution strips and bridge warnings while rendering Chinese formula note titles for forensics and financial_radar', async () => {
    const bankStock: StockDetail = {
      code: '600036',
      name: '招商银行',
      exchange: 'SH',
      industry_sw1: '银行',
      industry_sw2: '股份制银行Ⅱ',
      list_date: '2002-04-09',
      is_st: false,
      is_active: true,
      snapshot_available: true,
    }

    const bankSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      code: '600036',
      name: '招商银行',
      industry_sw1: '银行',
      industry_sw2: '股份制银行Ⅱ',
      radar: {
        scoring_profile: 'financial',
        profitability: 84,
        moat: 86,
        balance_sheet: 78,
        cashflow_quality: 85,
        valuation_margin: 82,
        total_score: 83,
        bear_cases: ['净息差收窄周期对银行盈利增速形成约束。'],
      },
      peer_metrics: {
        ...SAMPLE_SNAPSHOT.peer_metrics,
        code: '600036',
        name: '招商银行',
        industry_sw1: '银行',
        is_financial: true,
      },
      formula_notes: {
        ...SAMPLE_SNAPSHOT.formula_notes,
        forensics: '主业利润拆解与杜邦三因子口径说明。',
        financial_radar: '金融业五维雷达与 PB-ROE 专项评估口径。',
      },
      forensics: {
        earnings_quality_tag: 'financial_special',
        earnings_quality_label: '金融特殊结构',
        verdict: '金融业态豁免工业利润剥离惩罚，重点核查 ROE 与分红耐力。',
        core_profit_share_3y_pct: 82.0,
        invest_profit_share_3y_pct: 42.0,
        non_recurring_share_3y_pct: 2.5,
        ocf_to_core_profit_3y_pct: null,
        interest_burden_pct: null,
        investment_assets_yuan: 3.2e12,
        investment_assets_ratio_pct: 48.0,
        dupont_roe_5y_avg_pct: 14.2,
        dupont_net_margin_5y_avg_pct: 41.0,
        dupont_asset_turnover_5y_avg: null,
        dupont_equity_multiplier_5y_avg: 11.2,
        findings: [],
        annual_decomposition: [],
        dupont_series: [],
        capital_allocation: null,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600036') {
        return Promise.resolve(jsonResponse(bankStock, 200))
      }
      if (pathname === '/api/stocks/600036/snapshot') {
        return Promise.resolve(jsonResponse(bankSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const { container } = renderStockPage('/stock/600036')

    expect(await screen.findByRole('heading', { name: '招商银行' })).toBeInTheDocument()
    expect(await screen.findByText('利润含金量与表内结构速览')).toBeInTheDocument()
    expect(screen.queryByRole('note', { name: '利润成色鉴真提示' })).not.toBeInTheDocument()
    expect(container.querySelectorAll('.discovery-caution-strip')).toHaveLength(0)
    expect(container.querySelectorAll('.forensic-bridge-danger')).toHaveLength(0)
    expect(container.querySelectorAll('.forensic-bridge-warn')).toHaveLength(0)

    fireEvent.click(screen.getByText(/展开查看全部定量指标计算公式/))
    expect(screen.getByText('利润含金量与杜邦/资本配置口径')).toBeInTheDocument()
    expect(screen.getByText('金融业专项五维评价口径')).toBeInTheDocument()

    const dossier = formatStockDossierMarkdown(bankStock, bankSnapshot)
    expect(dossier).toContain('**利润含金量与杜邦/资本配置口径**')
    expect(dossier).toContain('**金融业专项五维评价口径**')
  })

  it('renders red badge and red caution strip for subsidy_inflated and supports force-resync from legacy forensics fallback inside StockPage', async () => {
    const legacySnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      forensics: null,
    }
    const hydratedSubsidySnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      forensics: {
        earnings_quality_tag: 'subsidy_inflated',
        earnings_quality_label: '非经常性损益或补贴占比偏高',
        verdict: '近3年非经常性损益与补贴占比 51.4%，需警惕主业真实造血能力不足。',
        core_profit_share_3y_pct: 48.6,
        invest_profit_share_3y_pct: 3.2,
        non_recurring_share_3y_pct: 51.4,
        ocf_to_core_profit_3y_pct: 82.0,
        interest_burden_pct: 12.0,
        investment_assets_yuan: 4.5e9,
        investment_assets_ratio_pct: 6.8,
        dupont_roe_5y_avg_pct: 9.4,
        dupont_net_margin_5y_avg_pct: 12.1,
        dupont_asset_turnover_5y_avg: 0.62,
        dupont_equity_multiplier_5y_avg: 1.25,
        findings: [],
        annual_decomposition: [],
        dupont_series: [],
        capital_allocation: null,
      },
    }

    const syncUrls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const request = asRequest(input)
      const url = new URL(request.url)
      if (url.pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (url.pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (url.pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(legacySnapshot, 200))
      }
      if (
        url.pathname === '/api/stocks/600519/sync' &&
        url.searchParams.get('force') === 'true' &&
        request.method === 'POST'
      ) {
        syncUrls.push(request.url)
        return Promise.resolve(jsonResponse(hydratedSubsidySnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${url.pathname}` }, 500))
    })

    renderStockPage('/stock/600519')

    fireEvent.click(await screen.findByRole('tab', { name: '利润真相' }))
    expect(await screen.findByText('当前快照暂未包含利润真相深拆字段')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '查看财务分析' }))
    expect(screen.getByRole('tab', { name: '财务分析' })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('tab', { name: '利润真相' }))
    fireEvent.click(await screen.findByRole('button', { name: '立即重算并刷新利润真相' }))

    expect(await screen.findByText('利润含金量深度鉴真')).toBeInTheDocument()
    expect(syncUrls.some((u) => u.endsWith('/api/stocks/600519/sync?force=true'))).toBe(true)

    const headerRow = screen.getByRole('heading', { name: '贵州茅台' }).closest('.stock-title-row')
    expect(headerRow?.querySelector('.quality-badge-red')).toBeInTheDocument()
    const cautionStrip = screen.getByRole('note', { name: '利润成色鉴真提示' })
    expect(cautionStrip).toHaveClass('discovery-caution-strip-red')
  })

  it('renders 30-second Quick Checkup Card verdicts across core_cash_cow, 600177 investment_driven, 600036 financial exemption, and extreme subsidy fallback', async () => {
    const baseForensics: StockForensicsSection = {
      earnings_quality_tag: 'core_cash_cow',
      earnings_quality_label: '主业造血现金牛',
      verdict: '近3年主业核心营业利润占比 98.4%，盈利纯度极高。',
      core_profit_share_3y_pct: 98.4,
      invest_profit_share_3y_pct: 0.6,
      non_recurring_share_3y_pct: 1.0,
      ocf_to_core_profit_3y_pct: 107.2,
      interest_burden_pct: 0.3,
      investment_assets_yuan: 8.5e8,
      investment_assets_ratio_pct: 0.3,
      dupont_roe_5y_avg_pct: 31.8,
      dupont_net_margin_5y_avg_pct: 49.4,
      dupont_asset_turnover_5y_avg: 0.56,
      dupont_equity_multiplier_5y_avg: 1.15,
      findings: [],
      annual_decomposition: [],
      dupont_series: [],
      capital_allocation: null,
    }
    const cashCowSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      forensics: baseForensics,
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(cashCowSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const cowView = renderStockPage('/stock/600519')
    const cowCheckup = await screen.findByRole('region', { name: '30 秒小白体检卡' })
    const cowCards = cowCheckup.querySelectorAll('.quick-checkup-card')
    expect(cowCards).toHaveLength(3)
    expect(cowCards[0]).toHaveAttribute('data-tone', 'signal')
    expect(cowCards[0]).toHaveTextContent('赚的是真钱吗？')
    expect(cowCards[0]).toHaveTextContent('主业造血扎实 · 主业核心利润占 98.4%')
    expect(cowCards[1]).toHaveAttribute('data-tone', 'amber')
    expect(cowCards[1]).toHaveTextContent('零红灯、1 项温和提示，整体财务底座较稳')
    expect(cowCards[2]).toHaveAttribute('data-tone', 'signal')
    expect(cowCards[2]).toHaveTextContent('10年 PE 分位 26.5%')
    expect(cowCards[2]).toHaveTextContent('低于近10年多数时间 · 偏便宜')
    expect(cowCards[2]).toHaveTextContent('当前股息率 3.45%')

    fireEvent.click(screen.getByRole('button', { name: '查看利润真相 →' }))
    expect(screen.getByRole('tab', { name: '利润真相' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: '看排雷清单 →' }))
    expect(screen.getByRole('tab', { name: '风险排雷' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: '看估值分位 →' }))
    expect(screen.getByRole('tab', { name: '估值' })).toHaveAttribute('aria-selected', 'true')
    cowView.unmount()

    const youngorStock: StockDetail = {
      ...SAMPLE_STOCK,
      code: '600177',
      name: '雅 戈 尔',
      industry_sw1: '纺织服饰',
      industry_sw2: '服装家纺',
    }
    const youngorSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      code: '600177',
      name: '雅 戈 尔',
      valuation: {
        ...SAMPLE_SNAPSHOT.valuation,
        pe_percentile_10y: 82.5,
        dividend_yield_pct: 4.1,
      },
      financial_ct: {
        ...SAMPLE_SNAPSHOT.financial_ct,
        overall_status: 'red',
        red_count: 1,
        yellow_count: 2,
      },
      forensics: {
        ...baseForensics,
        earnings_quality_tag: 'investment_driven',
        earnings_quality_label: '盈利高度依赖对外投资',
        verdict: '近3年投资与公允价值变动收益占营业利润 64.2%。',
        core_profit_share_3y_pct: 33.4,
        invest_profit_share_3y_pct: 64.2,
        non_recurring_share_3y_pct: 4.8,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600177') {
        return Promise.resolve(jsonResponse(youngorStock, 200))
      }
      if (pathname === '/api/stocks/600177/snapshot') {
        return Promise.resolve(jsonResponse(youngorSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const youngorView = renderStockPage('/stock/600177')
    expect(await screen.findByRole('heading', { name: '雅戈尔' })).toBeInTheDocument()
    const youngorCheckup = await screen.findByRole('region', { name: '30 秒小白体检卡' })
    const youngorCards = youngorCheckup.querySelectorAll('.quick-checkup-card')
    expect(youngorCards[0]).toHaveAttribute('data-tone', 'danger')
    expect(youngorCards[0]).toHaveTextContent(
      '高度警惕 · 近3年投资/公允价值收益占营业利润 64.2%，需核查主业是否真赚钱',
    )
    expect(youngorCards[1]).toHaveAttribute('data-tone', 'danger')
    expect(youngorCards[1]).toHaveTextContent('发现 1 项财报红灯（2 项黄灯），先看具体风险点')
    expect(youngorCards[2]).toHaveAttribute('data-tone', 'amber')
    expect(youngorCards[2]).toHaveTextContent('处于近10年高位区间 · 安全边际收窄')
    youngorView.unmount()

    const bankStock: StockDetail = {
      ...SAMPLE_STOCK,
      code: '600036',
      name: '招商银行',
      industry_sw1: '银行',
      industry_sw2: '股份制银行Ⅱ',
    }
    const bankSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      code: '600036',
      name: '招商银行',
      industry_sw1: '银行',
      industry_sw2: '股份制银行Ⅱ',
      valuation: {
        ...SAMPLE_SNAPSHOT.valuation,
        pb_percentile_10y: 18.0,
        dividend_yield_pct: 5.4,
      },
      financial_ct: {
        overall_status: 'green',
        red_count: 0,
        yellow_count: 0,
        green_count: 3,
        checks: [],
      },
      radar: {
        ...SAMPLE_SNAPSHOT.radar,
        scoring_profile: 'financial',
      },
      forensics: {
        ...baseForensics,
        earnings_quality_tag: 'financial_special',
        earnings_quality_label: '金融特殊结构',
        verdict: '金融业豁免工业主业剥离。',
        core_profit_share_3y_pct: null,
        non_recurring_share_3y_pct: null,
        ocf_to_core_profit_3y_pct: null,
        interest_burden_pct: null,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600036') {
        return Promise.resolve(jsonResponse(bankStock, 200))
      }
      if (pathname === '/api/stocks/600036/snapshot') {
        return Promise.resolve(jsonResponse(bankSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const bankView = renderStockPage('/stock/600036')
    const bankCheckup = await screen.findByRole('region', { name: '30 秒小白体检卡' })
    const bankCards = bankCheckup.querySelectorAll('.quick-checkup-card')
    expect(bankCards[0]).toHaveAttribute('data-tone', 'cobalt')
    expect(bankCards[0]).toHaveTextContent('金融业专项口径')
    expect(bankCards[1]).toHaveAttribute('data-tone', 'signal')
    expect(bankCards[1]).toHaveTextContent('零红灯零黄灯，现金流、偿债与应收表现稳健')
    expect(bankCards[2]).toHaveAttribute('data-tone', 'signal')
    expect(bankCards[2]).toHaveTextContent('10年 PB 分位 18.0%')
    expect(bankCards[2]).toHaveTextContent('当前股息率 5.40%')
    bankView.unmount()

    const subsidyExtremeSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      valuation: {
        ...SAMPLE_SNAPSHOT.valuation,
        pe_percentile_10y: null,
        pb_percentile_10y: null,
      },
      forensics: {
        ...baseForensics,
        earnings_quality_tag: 'subsidy_inflated',
        earnings_quality_label: '补贴 / 一次性损益偏高',
        non_recurring_share_3y_pct: 999.0,
        ocf_to_core_profit_3y_pct: 999.0,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(subsidyExtremeSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    renderStockPage('/stock/600519')
    const extremeCheckup = await screen.findByRole('region', { name: '30 秒小白体检卡' })
    const extremeCards = extremeCheckup.querySelectorAll('.quick-checkup-card')
    expect(extremeCards[0]).toHaveAttribute('data-tone', 'amber')
    expect(extremeCards[0]).toHaveTextContent('全靠非经扭亏')
    expect(extremeCards[0]).not.toHaveTextContent('999')
    expect(extremeCards[2]).toHaveAttribute('data-tone', 'cobalt')
    expect(extremeCards[2]).toHaveTextContent(
      '暂缺足够长周期估值分位，建议结合 PE/PB 与股息率对比同业',
    )
    expect(screen.queryByText(/999\.0%/)).not.toBeInTheDocument()
  })

  it('groups tabs cleanly, replaces ribbon/decision labels, and switches simple/pro viewMode with persistent advanced disclosures', async () => {
    const richSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      forensics: {
        earnings_quality_tag: 'core_cash_cow',
        earnings_quality_label: '主业造血现金牛',
        verdict: '主业现金牛。',
        core_profit_share_3y_pct: 98.4,
        invest_profit_share_3y_pct: 0.6,
        non_recurring_share_3y_pct: 1.0,
        ocf_to_core_profit_3y_pct: 107.2,
        interest_burden_pct: 0.3,
        investment_assets_yuan: 8.5e8,
        investment_assets_ratio_pct: 0.3,
        dupont_roe_5y_avg_pct: 31.8,
        dupont_net_margin_5y_avg_pct: 49.4,
        dupont_asset_turnover_5y_avg: 0.56,
        dupont_equity_multiplier_5y_avg: 1.15,
        findings: [],
        annual_decomposition: [],
        dupont_series: [
          {
            year: 2025,
            roe_pct: 32.5,
            net_margin_pct: 49.4,
            asset_turnover: 0.56,
            equity_multiplier: 1.15,
          },
        ],
        capital_allocation: null,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const pathname = new URL(asRequest(input).url).pathname
      if (pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse({ ...SAMPLE_STOCK, name: '贵 州 茅 台' }, 200))
      }
      if (pathname === '/api/stocks/600519/snapshot') {
        return Promise.resolve(jsonResponse(richSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${pathname}` }, 500))
    })

    const { container } = renderStockPage('/stock/600519')

    expect(await screen.findByRole('heading', { name: '贵州茅台' })).toBeInTheDocument()
    expect(await screen.findByText('财报排雷与市场预期')).toBeInTheDocument()
    expect(screen.queryByText('CT 排雷与隐含预期')).not.toBeInTheDocument()

    const tabBar = screen.getByRole('tablist', { name: '个股分析维度' })
    expect(tabBar).toHaveClass('tab-bar-grouped')
    expect(tabBar.querySelector('.tab-group-divider')).toBeInTheDocument()
    expect(tabBar.querySelectorAll('.tab-group-tag')).toHaveLength(2)
    expect(screen.getByText('核心必看')).toBeInTheDocument()
    expect(screen.getByText('深度研究')).toBeInTheDocument()

    const simpleBtn = screen.getByRole('button', { name: '简洁视角' })
    const proBtn = screen.getByRole('button', { name: '专业视角' })
    expect(simpleBtn).toHaveAttribute('aria-pressed', 'true')
    expect(proBtn).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('region', { name: '30 秒小白体检卡' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '估值' }))
    const dcfDisclosure = container.querySelector('details.advanced-disclosure')
    expect(dcfDisclosure).not.toBeNull()
    expect(dcfDisclosure).not.toHaveAttribute('open')
    expect(
      screen.getByText('进阶估值模型 · 市场隐含 10Y FCF 增速 +8.42%（点击展开调节折现率与倍数）'),
    ).toBeInTheDocument()

    fireEvent.click(proBtn)
    expect(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('pro')
    expect(proBtn).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('region', { name: '30 秒小白体检卡' })).not.toBeInTheDocument()
    expect(dcfDisclosure).toHaveAttribute('open')

    fireEvent.click(screen.getByRole('tab', { name: '利润真相' }))
    const dupontDisclosure = container.querySelector('details.advanced-disclosure')
    expect(dupontDisclosure).not.toBeNull()
    expect(dupontDisclosure).toHaveAttribute('open')

    fireEvent.click(simpleBtn)
    expect(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('simple')
    expect(simpleBtn).toHaveAttribute('aria-pressed', 'true')
    expect(dupontDisclosure).not.toHaveAttribute('open')
    expect(screen.getByRole('region', { name: '30 秒小白体检卡' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '投资决策' }))
    expect(await screen.findByText('免费规则校验可用')).toBeInTheDocument()
    expect(screen.queryByText('纯规则零额度可用')).not.toBeInTheDocument()
  })

  it('displays live quote freshness badge, valuation change_pct, fast refreshQuote, and separate force full sync', async () => {
    const snapshotUrls: string[] = []
    const syncUrls: string[] = []

    const liveSnapshot: StockSnapshotPayload = {
      ...SAMPLE_SNAPSHOT,
      quote_status: 'live',
      quote_updated_at: '2026-11-20T02:20:10Z',
      quote_source: 'tencent',
      valuation: {
        ...SAMPLE_SNAPSHOT.valuation,
        close: 1536.0,
        change_pct: 1.05,
      },
    }
    const refreshedLiveSnapshot: StockSnapshotPayload = {
      ...liveSnapshot,
      quote_updated_at: '2026-11-20T02:21:00Z',
      valuation: {
        ...liveSnapshot.valuation,
        close: 1542.5,
        change_pct: 1.48,
      },
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const request = asRequest(input)
      const url = new URL(request.url)
      if (url.pathname === '/api/auth/refresh') {
        return Promise.resolve(jsonResponse({ detail: '未登录' }, 401))
      }
      if (url.pathname === '/api/stocks/600519') {
        return Promise.resolve(jsonResponse(SAMPLE_STOCK, 200))
      }
      if (url.pathname === '/api/stocks/600519/snapshot') {
        snapshotUrls.push(`${url.pathname}${url.search}`)
        if (url.searchParams.get('refresh_quote') === 'true') {
          return Promise.resolve(jsonResponse(refreshedLiveSnapshot, 200))
        }
        return Promise.resolve(jsonResponse(liveSnapshot, 200))
      }
      if (
        url.pathname === '/api/stocks/600519/sync' &&
        url.searchParams.get('force') === 'true' &&
        request.method === 'POST'
      ) {
        syncUrls.push(`${url.pathname}${url.search}`)
        return Promise.resolve(jsonResponse(refreshedLiveSnapshot, 200))
      }
      return Promise.resolve(jsonResponse({ detail: `Unhandled ${url.pathname}` }, 500))
    })

    renderStockPage('/stock/600519')

    expect(await screen.findByText('盘中实时 10:20:10')).toBeInTheDocument()
    expect(snapshotUrls[0]).toBe('/api/stocks/600519/snapshot')
    const ribbon = screen.getByLabelText('核心定量速览')
    expect(within(ribbon).getByText('1,536.00')).toBeInTheDocument()
    const initialChange = within(ribbon).getByText('+1.05%')
    expect(initialChange).toHaveClass('up')

    fireEvent.click(screen.getByRole('button', { name: '刷新行情' }))
    expect(await screen.findByText('盘中实时 10:21:00')).toBeInTheDocument()
    expect(within(ribbon).getByText('1,542.50')).toBeInTheDocument()
    expect(within(ribbon).getByText('+1.48%')).toHaveClass('up')
    expect(snapshotUrls).toContain('/api/stocks/600519/snapshot?refresh_quote=true')
    expect(syncUrls).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: '重算财报' }))
    await waitFor(() => {
      expect(syncUrls).toContain('/api/stocks/600519/sync?force=true')
    })
  })
})
