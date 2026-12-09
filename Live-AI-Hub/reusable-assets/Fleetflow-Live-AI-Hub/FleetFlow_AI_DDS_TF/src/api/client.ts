import type { RouteAdvisorResponse, ControlTowerTripAssignment, CatalogDataset, CrmDataset, CustomerAccountSubscriptionLookup, DdsUser, DispatchQueueDataset, DriverDispatchStatus, ExecutiveDashboard, FleetFlowTripStatusAgentResponse, FleetOverview, OperatingLocationInput, OperatingLocationRecord, OperatingLocationsDataset, RiskFeatureRouteLookup, RiskFeatureUpdate, RouteCustomerOperatorDataset, RouteCustomerOperatorRecord, TowerSummary, TripRoutingBulkChanges, TripRoutingDataset, TripRoutingRecord, TripRoutingReferenceOptions } from '../types';
import type { SelectedRouteDetails } from '../components/RouteGuideMap';

const baseUrl = import.meta.env.VITE_API_BASE_URL ?? '/api';

type RouteAdvisorInput = SelectedRouteDetails & {
  expectedRevision?: string;
  selectedRouteId?: string;
  selectedRouteName?: string;
};

export class FleetFlowRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'FleetFlowRequestError';
  }
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const payload = await response.json().catch(() => undefined);
  if (!response.ok) throw new FleetFlowRequestError(response.status, payload?.detail ?? payload?.title ?? `Request failed (${response.status})`);
  if (payload === undefined) throw new Error('FleetFlow returned an invalid response.');
  return payload as T;
}

function request<T>(path: string, init?: RequestInit) {
  return fetchJson<T>(`${baseUrl}${path}`, init);
}

const authenticationRequest = fetchJson;

export const api = {
  catalogPage: (path: string, search: string, cursor?: string, signal?: AbortSignal) => {
    const query = new URLSearchParams({ catalogPage: '1', search });
    if (cursor) query.set('cursor', cursor);
    return request<CatalogDataset>(`${path}?${query}`, { signal });
  },
  me: (signal?: AbortSignal) => request<{ user: DdsUser }>('/me', { signal }),
  authenticationMode: () => authenticationRequest<{ mode: 'oci' | 'local-direct' | 'bypass' }>('/auth/mode'),
  localDirectLogin: (username: string, password: string) => authenticationRequest<{ user: DdsUser }>('/auth/local/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  summary: () => request<TowerSummary>('/control-tower/summary'),
  operatorHomeDashboard: (signal?: AbortSignal) => request<ExecutiveDashboard>('/dashboard/home', { signal }),
  operatorHomeRoutes: (page: number, signal?: AbortSignal) => request<{ operatorRoutes: TripRoutingRecord[]; operatorRoutesHasMore: boolean }>('/dashboard/home/routes?page=' + page, { signal }),
  // Keep the Control Tower's first map route independent from the broad API
  // bridge.  The queue is rendered immediately and a row click updates
  // selectedTrip, which RouteGuideMap observes to redraw the route.
  dispatchQueue: (page = 0) => request<DispatchQueueDataset>(`/control-tower/dispatch-queue?page=${Math.max(0, page)}`),
  controlTowerTripAssignment: (tripId: string) => request<ControlTowerTripAssignment>(`/trips/${encodeURIComponent(tripId)}/dispatch-assignment`),
  approveAiAgentReview: (tripRoutingId: number, body: { tripId: string; selectedRoute: string; approverComments: string; approvalProof: string; reviewAnswer: string; routeEstimate: { distanceKm: number; barrierCount: number }; expectedRevision: string }) => request<{ tripRouting: TripRoutingRecord; markdownStatus?: 'SAVED' | 'PENDING'; embeddingStatus?: 'SAVED' | 'PENDING' }>(`/shipping/route-selected/${tripRoutingId}/ai-agent-approval`, { method: 'POST', body: JSON.stringify(body) }),
  routeAdvisor: (route: RouteAdvisorInput) => {
    const init = { method: 'POST', body: JSON.stringify({ route }) };
    return request<RouteAdvisorResponse>('/route-advisor', init);
  },
  fleetFlowTripStatusAgent: (tripId: string) => request<FleetFlowTripStatusAgentResponse>('/ai-agent/fleet-flow/trip-status', { method: 'POST', body: JSON.stringify({ tripId }) }),
  fleetKnowledgeChat: (question: string) => request<{ answer: string; citations: Array<{ tripId: string; tripRoutingId: number; relevance: number }>; profileName: string }>('/fleet/knowledge-chat', { method: 'POST', body: JSON.stringify({ question }) }),
  customerAccountSubscription: (tripId: string) => request<CustomerAccountSubscriptionLookup>(`/crm/customer-accounts/subscription?tripId=${encodeURIComponent(tripId)}`),
  shippingInventory: () => request<CrmDataset>('/shipping/inventory'),
  shipmentOrderPage: (status: 'APPROVED' | 'CONFIRMED' | 'HOLD', page: number, search: string, signal?: AbortSignal) => {
    const query = new URLSearchParams({ status, page: String(page), search });
    return request<TripRoutingDataset & { totalCount: number; page: number; pageSize: number }>(
      `/shipping/shipment-orders?${query}`, { signal },
    );
  },
  confirmShipmentOrder: (tripRoutingId: number, expectedRevision: string) => request<{ record: TripRoutingRecord }>(`/shipping/shipment-orders/${tripRoutingId}/confirm`, { method: 'POST', body: JSON.stringify({ expectedRevision }) }),
  holdShipmentOrder: (tripRoutingId: number, expectedRevision: string) => request<{ record: TripRoutingRecord }>(`/shipping/shipment-orders/${tripRoutingId}/hold`, { method: 'POST', body: JSON.stringify({ expectedRevision }) }),
  operatingLocations: () => request<OperatingLocationsDataset>('/shipping/operating-locations'),
  createOperatingLocation: (body: OperatingLocationInput) => request<{ record: OperatingLocationRecord }>('/shipping/operating-locations', { method: 'POST', body: JSON.stringify(body) }),
  updateOperatingLocation: (routeId: number, body: OperatingLocationInput) => request<{ record: OperatingLocationRecord }>(`/shipping/operating-locations/${routeId}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteOperatingLocation: (routeId: number) => request<{ routeId: number }>(`/shipping/operating-locations/${routeId}`, { method: 'DELETE' }),
  routeSelected: () => request<TripRoutingDataset>('/shipping/route-selected'),
  tripSummaryByTripId: (tripId: string, signal?: AbortSignal) => request<{ tripRoutingId: number; tripId: string; markdown: string; formattedMarkdown?: string }>(`/shipping/trip-summary/${encodeURIComponent(tripId)}`, { signal }),
  formatTripSummary: (tripRoutingId: number) => request<{ tripId: string; reportMarkdown: string; model: string; provider: string; cached: boolean }>(`/shipping/route-selected/${tripRoutingId}/trip-summary/format`, { method: 'POST' }),
  routeSelectedOptions: () => request<TripRoutingReferenceOptions>('/shipping/route-selected/options'),
  generateRouteSelected: () => request<{ records: TripRoutingRecord[]; count: number }>('/shipping/route-selected/generate', { method: 'POST', body: JSON.stringify({ count: 10 }) }),
  updateRouteSelected: (tripRoutingId: number, body: { source: string; destination: string; routeCustomerId: number; routeDriverId: number; equipmentId: number; equipmentQuantity: number; equipmentTimeSensitive?: 'Y' | 'N'; shipmentAt?: string; expectedRevision: string; status?: 'NEW' | 'RECOMMENDED' | 'APPROVED' }) => request<{ record: TripRoutingRecord }>(`/shipping/route-selected/${tripRoutingId}`, { method: 'PUT', body: JSON.stringify(body) }),
  bulkUpdateRouteSelected: (tripRoutingIds: number[], changes: TripRoutingBulkChanges, expectedRevisions: Record<number, string>) => request<{ records: TripRoutingRecord[]; updatedCount: number }>('/shipping/route-selected', { method: 'PATCH', body: JSON.stringify({ tripRoutingIds, changes, expectedRevisions }) }),
  deleteRouteSelected: (tripRoutingIds: number[], expectedRevisions: Record<number, string>) => request<{ tripRoutingIds: number[]; deletedCount: number }>('/shipping/route-selected', { method: 'DELETE', body: JSON.stringify({ tripRoutingIds, expectedRevisions }) }),
  riskFeatureRoute: (tripId: string) => request<RiskFeatureRouteLookup>(`/kpis/risk-features/route?tripId=${encodeURIComponent(tripId)}`),
  updateRiskFeature: (featureId: string, body: RiskFeatureUpdate) => request<{ record: Record<string, unknown> }>(`/kpis/risk-features/${encodeURIComponent(featureId)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteRiskFeatures: (featureIds: string[]) => request<{ featureIds: string[]; deletedCount: number }>('/kpis/risk-features', { method: 'DELETE', body: JSON.stringify({ featureIds }) }),
  fleetOverview: () => request<FleetOverview>('/fleet/overview'),
  routeCustomerOperators: () => request<RouteCustomerOperatorDataset>('/fleet/customer-operators'),
  updateRouteCustomerOperator: (routeCustomerId: number, operatorName: RouteCustomerOperatorRecord['operatorName']) => request<{ record: RouteCustomerOperatorRecord; removedFromScope?: boolean }>(`/fleet/customer-operators/${routeCustomerId}`, { method: 'PUT', body: JSON.stringify({ operatorName }) }),
  driverDispatchStatus: (driverName: string, tripId: string) => request<DriverDispatchStatus>(`/fleet/driver-statuses/driver/${encodeURIComponent(driverName)}?tripId=${encodeURIComponent(tripId)}`),
};
