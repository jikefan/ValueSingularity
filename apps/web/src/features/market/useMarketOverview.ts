import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { getRealtimeRefetchInterval } from '../../lib/marketClock'
import { queryKeys } from '../../lib/queryKeys'

export function useMarketOverview() {
  return useQuery({
    queryKey: queryKeys.market.overview(),
    queryFn: ({ signal }) => api.marketOverview(signal),
    refetchInterval: () => getRealtimeRefetchInterval(30_000),
  })
}

export function useRefreshMarketOverview() {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: () => api.marketOverview(undefined, { refreshQuote: true }),
    onSuccess: (fresh) => {
      queryClient.setQueryData(queryKeys.market.overview(), fresh)
      void queryClient.invalidateQueries({ queryKey: queryKeys.market.discovery() })
    },
  })
  return {
    refresh: () => mutation.mutate(),
    isRefreshing: mutation.isPending,
  }
}

export function useMarketDiscovery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.market.discovery(),
    queryFn: ({ signal }) => api.getMarketDiscovery(signal),
    enabled,
    refetchInterval: () => getRealtimeRefetchInterval(60_000),
  })
}
