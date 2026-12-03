import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api/client';
import type { ExecutiveDashboard } from './types';

export function useOperatorDashboard(refreshToken: number) {
  const [dashboard, setDashboard] = useState<ExecutiveDashboard>();
  const [loading, setLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState('');
  const dashboardRequest = useRef<AbortController>();
  const routeRequest = useRef<AbortController>();
  const routePage = useRef(0);

  const refreshDashboard = useCallback(async () => {
    dashboardRequest.current?.abort();
    routeRequest.current?.abort();
    routeRequest.current = undefined;
    const request = new AbortController();
    dashboardRequest.current = request;
    setLoading(true);
    setMoreLoading(false);
    setError('');

    try {
      const response = await api.operatorHomeDashboard(request.signal);
      if (request.signal.aborted) return;
      routePage.current = 0;
      setDashboard(response);
    } catch (requestError) {
      if (!request.signal.aborted) {
        setError(requestError instanceof Error ? requestError.message : 'The operator-scoped Shipment order overview could not be loaded.');
      }
    } finally {
      if (!request.signal.aborted) {
        dashboardRequest.current = undefined;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshDashboard();
    return () => {
      dashboardRequest.current?.abort();
      routeRequest.current?.abort();
    };
  }, [refreshDashboard, refreshToken]);

  async function loadMoreRoutes() {
    if (dashboardRequest.current || routeRequest.current || !dashboard?.operatorRoutesHasMore) return;
    const request = new AbortController();
    const nextPage = routePage.current + 1;
    routeRequest.current = request;
    setMoreLoading(true);
    setError('');

    try {
      const response = await api.operatorHomeRoutes(nextPage, request.signal);
      if (request.signal.aborted) return;
      routePage.current = nextPage;
      setDashboard((current) => {
        if (!current) return current;
        const routes = new Map((current.operatorRoutes ?? []).map(route => [route.tripRoutingId, route]));
        for (const route of response.operatorRoutes) routes.set(route.tripRoutingId, route);
        return {
          ...current,
          operatorRoutes: [...routes.values()],
          operatorRoutesHasMore: response.operatorRoutesHasMore,
        };
      });
    } catch (requestError) {
      if (!request.signal.aborted) {
        setError(requestError instanceof Error ? requestError.message : 'More routes could not be loaded.');
      }
    } finally {
      if (!request.signal.aborted) {
        routeRequest.current = undefined;
        setMoreLoading(false);
      }
    }
  }

  return { dashboard, loading, moreLoading, error, refreshDashboard, loadMoreRoutes };
}
