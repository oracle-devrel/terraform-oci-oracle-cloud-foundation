import { dateTimeLocal, shipmentTimeForSave } from './shipment-time';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, FleetFlowRequestError } from './api/client';
import { useCatalogPage } from './useCatalogPage';
import { useOperatorDashboard } from './useOperatorDashboard';
import type { RouteSelectorState, SelectedRouteDetails } from './components/RouteGuideMap';
import { FeatureBoundary } from './components/FeatureBoundary';
import { ModalDialog } from './components/ModalDialog';
import { ShipmentOrdersPage } from './components/ShipmentOrdersPage';
import { buildRouteTransportCostBreakdown, formatUsd } from './shipping-cost';
import type { ApprovalEvidence, RouteAdvisorResponse, ControlTowerTripAssignment, CatalogAnalytics, CrmDataset, CustomerAccountSubscriptionLookup, DdsUser, DispatchQueueDataset, DriverDispatchStatus, FleetFlowTripStatusAgentResponse, FleetOverview, OperatingLocationInput, OperatingLocationRecord, OperatingLocationsDataset, RiskFeatureRouteEvidence, RiskFeatureRouteLookup, RiskFeatureUpdate, RouteCustomerOperatorDataset, RouteCustomerOperatorRecord, TowerSummary, Trip, TripRoutingBulkChanges, TripRoutingDataset, TripRoutingRecord, TripRoutingReferenceOptions } from './types';

const RouteGuideMap = lazy(() => import('./components/RouteGuideMap').then(module => ({ default: module.RouteGuideMap })));
const FleetKnowledgeChatDialog = lazy(() => import('./components/FleetKnowledgeChatDialog'));

function FleetKnowledgeFeature({ onClose }: { onClose: () => void }) {
  return <FeatureBoundary fallback={
    <ModalDialog label="Fleet Knowledge" onClose={onClose}>
      <div className="workbench">
        <p role="alert">Fleet Knowledge could not load. Reload FleetFlow to try again.</p>
        <button className="reject-action" type="button" onClick={onClose}>Close</button>
      </div>
    </ModalDialog>
  }>
    <Suspense fallback={<p role="status">Loading Fleet Knowledge…</p>}>
      <FleetKnowledgeChatDialog onClose={onClose} />
    </Suspense>
  </FeatureBoundary>;
}

type CrmPage = 'customer-accounts' | 'customer-sales-orders';
type OmsPage = 'sales-orders' | 'order-lines' | 'delivery-commitments';
type ShippingPage = 'shipping-inventory' | 'shipping-orders' | 'shipping-route-selected' | 'shipping-operating-locations';
type KpiPage = 'cost-kpi' | 'risk-features';
type FleetPage = 'fleet-overview' | 'customer-operator-assignments' | 'vehicle-positions' | 'driver-statuses' | 'iot-telemetry';
type FleetDatasetPage = Exclude<FleetPage, 'fleet-overview' | 'customer-operator-assignments'>;
type AdministrationPage = 'ai-agent-test';
type AppPage = 'home' | 'control-tower' | 'fleet-knowledge' | 'flow-architecture' | AdministrationPage | CrmPage | OmsPage | ShippingPage | KpiPage | FleetPage;
type NavigationMenu = 'routeOperator' | 'routeDispatcher' | 'administration' | 'fleet' | 'shipping' | 'crm' | 'oms' | 'analytics';
type NavigationSectionId = NavigationMenu | 'route-operator' | 'route-dispatcher';
type NavigationItem = { icon?: ReactNode; page: Exclude<AppPage, 'home'>; label: string };
type RouteApprovalOutcome = {
  tripRouting?: TripRoutingRecord;
  markdownStatus?: 'SAVED' | 'PENDING';
  embeddingStatus?: 'SAVED' | 'PENDING';
  error?: string;
};
const primaryNavItems: Array<{ page: Extract<AppPage, 'home'>; icon: string; label: string }> = [
  { page: 'home', icon: '⌂', label: 'Home' },
];
const NO_DEMO_TRIPS: Trip[] = [];
const DATA_PAGE_SIZE = 10;

function isCrmPage(page: AppPage): page is CrmPage { return page === 'customer-accounts' || page === 'customer-sales-orders'; }
function isOmsPage(page: AppPage): page is OmsPage { return ['sales-orders', 'order-lines', 'delivery-commitments'].includes(page); }
function isShippingPage(page: AppPage): page is ShippingPage { return ['shipping-inventory', 'shipping-orders', 'shipping-route-selected', 'shipping-operating-locations'].includes(page); }
function isShippingAdministrationPage(page: AppPage) { return page === 'shipping-operating-locations'; }
function isFleetPage(page: AppPage): page is FleetPage { return ['fleet-overview', 'customer-operator-assignments', 'vehicle-positions', 'driver-statuses', 'iot-telemetry'].includes(page); }

function AccountSessionActions({ user, onSignOut, className = '' }: { user: DdsUser; onSignOut: () => void; className?: string }) {
  return <div className={`dds-session dds-session-header ${className}`}><span title={user.email ?? user.username}>Signed in as <b>{user.displayName}</b></span><button type="button" onClick={onSignOut}>Sign out</button></div>;
}

function initialAppPage(): AppPage {
  return 'home';
}

function ShippingContainerTruckIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.75 5.5h11v9.25h-11z" /><path d="M13.75 9.25h3.4l3.1 3.1v2.4h-6.5z" /><path d="M5.25 8.5h5.75M5.25 11.5h5.75M17.15 9.25v3.1h3.1" /><circle cx="6.2" cy="16.75" r="1.7" /><circle cx="17.65" cy="16.75" r="1.7" /></svg>;
}

function LoginLockIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4.5" y="10" width="15" height="10" rx="2" /><path d="M8 10V7.25a4 4 0 0 1 8 0V10" /><path d="M12 14.25v2" /></svg>;
}

function RouteOperatorNavIcon({ kind }: { kind: 'agent' | 'knowledge' | 'operator' | 'tower' }) {
  const svgProps = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (kind === 'operator') return <svg viewBox="0 0 24 24" aria-hidden="true" {...svgProps}><circle cx="12" cy="12" r="7.5" /><path d="m14.7 9.3-1.85 4.05-4.05 1.85 1.85-4.05z" /><path d="M12 2.5v2M21.5 12h-2M12 21.5v-2M2.5 12h2" /></svg>;
  if (kind === 'tower') return <svg viewBox="0 0 24 24" aria-hidden="true" {...svgProps}><path d="M6.5 21V5.5h11V21M4 21h16M9.5 9h1M13.5 9h1M9.5 13h1M13.5 13h1M10.5 21v-4h3v4" /><path d="M8.5 5.5 12 2.75l3.5 2.75" /></svg>;
  if (kind === 'knowledge') return <svg viewBox="0 0 24 24" aria-hidden="true" {...svgProps}><path d="M4 5.5c2.5-1.15 5.1-.8 8 1.05 2.9-1.85 5.5-2.2 8-1.05v12.2c-2.5-1.15-5.1-.8-8 1.05-2.9-1.85-5.5-2.2-8-1.05z" /><path d="M12 6.55v12.2M16.75 3.1v2.2M15.65 4.2h2.2" /></svg>;
  return <svg viewBox="0 0 24 24" aria-hidden="true" {...svgProps}><path d="M12 2.75 19 5.5v5.15c0 4.6-3.05 8.05-7 10.6-3.95-2.55-7-6-7-10.6V5.5z" /><circle cx="12" cy="9.25" r="2" /><path d="M8.75 16.3c.55-2.05 1.75-3.05 3.25-3.05s2.7 1 3.25 3.05" /></svg>;
}

type NavigationGlyphKind = 'analytics' | 'customer' | 'dispatch' | 'driver' | 'fleet' | 'location' | 'orders' | 'overview' | 'package' | 'route' | 'settings' | 'status' | 'telemetry' | 'trip' | 'users';

function NavigationGlyph({ kind }: { kind: NavigationGlyphKind }) {
  const svgProps = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const paths = (() => {
    switch (kind) {
      case 'analytics': return <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /><path d="m3.5 7.5 5 2.2 5-5 5 2.3" /></>;
      case 'customer': return <><circle cx="9" cy="8" r="3" /><path d="M3.5 19c.7-3.1 2.5-4.65 5.5-4.65s4.8 1.55 5.5 4.65M16 6.25h4.5M16 10h4.5M16 13.75h3" /></>;
      case 'dispatch': return <><path d="M3 5.25h11v9.5H3zM14 9.25h3.7l3.3 3.25v2.25H14z" /><circle cx="6.5" cy="16.75" r="1.75" /><circle cx="17.5" cy="16.75" r="1.75" /><path d="M6 8.5h5" /></>;
      case 'driver': return <><circle cx="12" cy="7.25" r="3.25" /><path d="M5.5 20c.75-4 2.9-6 6.5-6s5.75 2 6.5 6" /><path d="m16.5 11.9 1.45 1.45 2.55-2.75" /></>;
      case 'fleet': return <><path d="M3 7h11v9H3zM14 10h3.5l3.5 3.25V16h-7z" /><circle cx="6.5" cy="17.5" r="1.75" /><circle cx="17.5" cy="17.5" r="1.75" /><path d="M5.5 10h5" /></>;
      case 'location': return <><path d="M19 10.5c0 5.25-7 10.5-7 10.5S5 15.75 5 10.5a7 7 0 1 1 14 0Z" /><circle cx="12" cy="10.5" r="2.25" /></>;
      case 'orders': return <><path d="M6 3.5h9.5L20 8v12.5H6z" /><path d="M15.5 3.5V8H20M9 12h7M9 15.5h7M9 19h4" /></>;
      case 'overview': return <><rect x="3.5" y="3.5" width="7" height="7" rx="1" /><rect x="13.5" y="3.5" width="7" height="7" rx="1" /><rect x="3.5" y="13.5" width="7" height="7" rx="1" /><path d="M14 17h6.5M17.25 13.75v6.5" /></>;
      case 'package': return <><path d="m4 7 8-4 8 4v10l-8 4-8-4z" /><path d="m4 7 8 4 8-4M12 11v10" /></>;
      case 'route': return <><circle cx="6" cy="6" r="2" /><circle cx="18" cy="18" r="2" /><path d="M7.5 7.5c2.2 2.2 1 5.1 3.2 6.7 1.55 1.15 3.7.45 5.3 2.2" /></>;
      case 'settings': return <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06-2.15 2.15-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.5v.1h-3.05v-.1a1.65 1.65 0 0 0-1-1.5 1.65 1.65 0 0 0-1.82.33l-.06.06-2.15-2.15.06-.06A1.65 1.65 0 0 0 7.1 15a1.65 1.65 0 0 0-1.5-1H5.5v-3.05h.1a1.65 1.65 0 0 0 1.5-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06 2.15-2.15.06.06a1.65 1.65 0 0 0 1.82.33 1.65 1.65 0 0 0 1-1.5v-.1h3.05v.1a1.65 1.65 0 0 0 1 1.5 1.65 1.65 0 0 0 1.82-.33l.06-.06 2.15 2.15-.06.06A1.65 1.65 0 0 0 19.4 10a1.65 1.65 0 0 0 1.5 1h.1v3.05h-.1a1.65 1.65 0 0 0-1.5.95Z" /></>;
      case 'status': return <><path d="M5 4.5h14v15H5z" /><path d="m8 12 2.25 2.25L16 8.5" /></>;
      case 'telemetry': return <><path d="M3 12h3l2.1-5.25L12 18l2.1-6H21" /><path d="M4 5.25h.01M20 5.25h.01" strokeWidth="3" /></>;
      case 'trip': return <><path d="M6 3.5h12v17H6z" /><path d="M9 7.5h6M9 11h6M9 14.5h3" /><path d="m15.25 16 1.25 1.25 2.5-2.75" /></>;
      case 'users': return <><circle cx="9" cy="8" r="3" /><path d="M3.5 19c.7-3.1 2.5-4.65 5.5-4.65s4.8 1.55 5.5 4.65M16 5.5a2.75 2.75 0 0 1 0 5.5M17.5 14.5c1.8.55 2.75 2.05 3 4.5" /></>;
    }
  })();
  return <svg viewBox="0 0 24 24" aria-hidden="true" {...svgProps}>{paths}</svg>;
}

function App() {
  const [applicationTheme, setApplicationTheme] = useState<LoginTheme>(savedLoginTheme);
  const [user, setUser] = useState<DdsUser | null>();
  const [sessionCheckFailed, setSessionCheckFailed] = useState(false);
  const [sessionCheckAttempt, setSessionCheckAttempt] = useState(0);
  const [summary, setSummary] = useState<TowerSummary>();
  const [selectedTrip, setSelectedTrip] = useState<Trip>();
  const [selectedTripRouting, setSelectedTripRouting] = useState<TripRoutingRecord>();
  const [dispatchQueue, setDispatchQueue] = useState<DispatchQueueDataset>();
  const [dispatchPage, setDispatchPage] = useState(0);
  const [dispatchLoading, setDispatchLoading] = useState(false);
  const [dispatchError, setDispatchError] = useState('');
  const [toast, setToast] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [expandedMenus, setExpandedMenus] = useState<Record<NavigationMenu, boolean>>({ routeOperator: true, routeDispatcher: false, administration: false, fleet: false, shipping: false, crm: false, oms: false, analytics: false });
  const [routeDetails, setRouteDetails] = useState<SelectedRouteDetails>();
  const [routeSelector, setRouteSelector] = useState<RouteSelectorState>({ activeRouteId: 'primary', options: [] });
  const [routeAdvisorRecommendation, setRouteAdvisorRecommendation] = useState<RouteAdvisorResponse>();
  const [approvalConfirmation, setApprovalConfirmation] = useState<string>();
  const [selectedTripAssignment, setSelectedTripAssignment] = useState<ControlTowerTripAssignment>();
  const [driverDispatchStatus, setDriverDispatchStatus] = useState<DriverDispatchStatus>();
  const [driverDispatchStatusError, setDriverDispatchStatusError] = useState('');
  const [dispatchAssignmentRequest, setDispatchAssignmentRequest] = useState(0);
  const [activePage, setActivePage] = useState<AppPage>(initialAppPage);
  const [showFleetKnowledgeChat, setShowFleetKnowledgeChat] = useState(false);
  const [editingDispatchRoute, setEditingDispatchRoute] = useState<TripRoutingRecord>();
  const [approvedShipmentOrdersRefresh, setApprovedShipmentOrdersRefresh] = useState(0);
  const [homeDashboardRefresh, setHomeDashboardRefresh] = useState(0);
  const selectedTripRoutingRef = useRef<TripRoutingRecord>();
  const homeDispatchPriorityRef = useRef<TripRoutingRecord>();

  useEffect(() => {
    const controller = new AbortController();
    const deadline = window.setTimeout(() => {
      setSessionCheckFailed(true);
      controller.abort();
    }, 10_000);
    void api.me(controller.signal).then((response) => {
      if (controller.signal.aborted) return;
      if (!response?.user) throw new Error('FleetFlow returned no session profile.');
      setUser(response.user);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof FleetFlowRequestError && error.status === 401) setUser(null);
      else setSessionCheckFailed(true);
    }).finally(() => window.clearTimeout(deadline));
    return () => {
      window.clearTimeout(deadline);
      controller.abort();
    };
  }, [sessionCheckAttempt]);

  useEffect(() => {
    if (activePage !== 'control-tower' || summary) return undefined;
    let current = true;
    setLoading(true);
    void api.summary().then((data) => {
      if (!current) return;
      setSummary(data);
    }).catch((error: unknown) => { if (current) setToast(error instanceof Error ? error.message : 'Control Tower could not be loaded.'); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [activePage]);

  useEffect(() => {
    if (activePage !== 'control-tower') return undefined;
    let current = true;
    setDispatchLoading(true); setDispatchError('');
    void api.dispatchQueue(dispatchPage).then((response) => {
      if (!current) return;
      const homeSelectedRecord = homeDispatchPriorityRef.current;
      const prioritizedResponse = homeSelectedRecord
        ? {
          ...response,
          records: [
            homeSelectedRecord,
            ...response.records.filter((record) => record.tripRoutingId !== homeSelectedRecord.tripRoutingId),
          ].slice(0, response.pageSize),
        }
        : response;
      homeDispatchPriorityRef.current = undefined;
      setDispatchQueue(prioritizedResponse);
      // The queue's Oracle priority order is the source of truth for the
      // first map route; do not let the broader summary choose a different trip.
      if (prioritizedResponse.records[0] && !selectedTripRoutingRef.current) selectDispatchTrip(prioritizedResponse.records[0]);
    }).catch((error: unknown) => {
      if (current) setDispatchError(error instanceof Error ? error.message : 'Dispatch Queue data could not be loaded from Oracle.');
    }).finally(() => { if (current) setDispatchLoading(false); });
    return () => { current = false; };
  }, [activePage, dispatchPage]);

  useEffect(() => {
    if (!selectedTrip) return undefined;
    let current = true;
    setSelectedTripAssignment(undefined); setDriverDispatchStatus(undefined); setDriverDispatchStatusError('');
    void (selectedTripRouting
      ? Promise.resolve({ tripId: selectedTripRouting.tripId, customerName: selectedTripRouting.customerName, driverName: selectedTripRouting.driverName, equipmentName: selectedTripRouting.equipmentName, equipmentTimeSensitive: selectedTripRouting.equipmentTimeSensitive, correlationId: 'local-selected-' + selectedTripRouting.tripRoutingId })
      : api.controlTowerTripAssignment(selectedTrip.tripId)).then(async (assignment) => {
      if (!current) return;
      setSelectedTripAssignment(assignment);
      const status = await api.driverDispatchStatus(assignment.driverName, assignment.tripId);
      if (current) setDriverDispatchStatus(status);
    }).catch((error: unknown) => {
      if (current) {
        const message = error instanceof Error ? error.message : 'The selected external evidence could not be loaded.';
        setDriverDispatchStatusError(message);
      }
    });
    return () => { current = false; };
  }, [dispatchAssignmentRequest, selectedTrip?.tripId, selectedTripRouting?.tripRoutingId]);

  const toggleMenu = (menu: NavigationMenu) => setExpandedMenus((current) => ({ ...current, [menu]: !current[menu] }));

  function navigateTo(page: AppPage) {
    setActivePage(page);
  }

  function signOut() {
    window.location.assign('/auth/logout');
  }

  function selectDispatchTrip(record: TripRoutingRecord) {
    const trip: Trip = {
      tripId: record.tripId,
      shipmentId: 'Routing #' + record.tripRoutingId,
      origin: record.source,
      destination: record.destination,
      equipment: record.equipmentName,
      driver: record.driverName,
      status: record.status === 'APPROVED' ? 'ON_TIME' : 'AT_RISK',
      eta: record.shipmentAt,
      etaConfidence: .92,
      plannedPickup: new Date(record.shipmentAt).toLocaleString(),
      alert: {
        alertId: 'dispatch-routing-' + record.tripRoutingId,
        tripId: record.tripId,
        severity: record.equipmentTimeSensitive === 'Y' ? 'HIGH' : 'MEDIUM',
        title: 'Dispatch Queue route restriction',
        reason: 'Temporary operational restriction plotted for the selected Oracle dispatch route.',
        etaDeltaMinutes: 0,
        sourceTimestamp: record.shipmentAt,
        freshnessStatus: 'FRESH',
        qualityStatus: 'VALID',
        evidence: [{ sourceSystem: 'Oracle Autonomous AI Database', sourceRecordId: String(record.tripRoutingId), sourceVersion: 'FF_TRIP_ROUTING', sourceTimestamp: record.shipmentAt, freshnessStatus: 'FRESH', qualityStatus: 'VALID', lineage: ['FLEETFLOWUSER.FF_TRIP_ROUTING'] }],
      },
    };
    selectedTripRoutingRef.current = record;
    setSelectedTripRouting(record);
    setSelectedTrip(trip);
    setRouteDetails(undefined);
    setRouteSelector({ activeRouteId: 'primary', options: [] });
    setRouteAdvisorRecommendation(undefined);
    setApprovalConfirmation(undefined);
    setDispatchAssignmentRequest((request) => request + 1);
    setToast('Map updated for ' + trip.origin + ' → ' + trip.destination);
  }

  function openHomeRoute(record: TripRoutingRecord) {
    homeDispatchPriorityRef.current = record;
    setDispatchPage(0);
    selectDispatchTrip(record);
    setActivePage('control-tower');
  }

  function saveDispatchRoute(record: TripRoutingRecord) {
    setDispatchQueue((current) => current ? { ...current, records: current.records.map((item) => item.tripRoutingId === record.tripRoutingId ? record : item), fetchedAt: new Date().toISOString() } : current);
    selectDispatchTrip(record);
    setEditingDispatchRoute(undefined);
    setToast(`Route for ${record.tripId} was updated from Operating Locations.`);
  }

  function saveRouteAdvisorResult(response: RouteAdvisorResponse) {
    const record = response.tripRouting;
    const current = selectedTripRoutingRef.current;
    if (current && (current.tripRoutingId !== record.tripRoutingId || current.revision > record.revision)) return;
    setRouteAdvisorRecommendation(response);
    if (current) {
      const updated = { ...current, revision: record.revision, updatedAt: record.updatedAt };
      selectedTripRoutingRef.current = updated;
      setSelectedTripRouting(updated);
    }
    setDispatchQueue(dataset => dataset && {
      ...dataset,
      records: dataset.records.map(item => item.tripRoutingId === record.tripRoutingId && item.revision < record.revision
        ? { ...item, revision: record.revision, updatedAt: record.updatedAt }
        : item),
    });
  }

  function syncApprovedTrip(record: TripRoutingRecord) {
    if (record.status !== 'APPROVED') return;
    setSelectedTripRouting(record);
    setDispatchQueue((current) => {
      if (!current) return current;
      const isOnCurrentPage = current.records.some((item) => item.tripRoutingId === record.tripRoutingId);
      return {
        ...current,
        records: current.records.filter((item) => item.tripRoutingId !== record.tripRoutingId),
        totalCount: Math.max(0, current.totalCount - (isOnCurrentPage ? 1 : 0)),
        fetchedAt: new Date().toISOString(),
      };
    });
    setApprovedShipmentOrdersRefresh((value) => value + 1);
    setHomeDashboardRefresh((value) => value + 1);
  }

  async function approveRoute(routeId: string, approverComments: string, review: ApprovalEvidence): Promise<RouteApprovalOutcome> {
    const selectedRoute = routeDetails?.advisorRoutes.find((route) => route.routeId === routeId);
    try {
      if (!selectedRoute) throw new Error('Select a route before submitting approval.');
      const routeLabel = selectedRoute.routeName;
      const comments = approverComments.trim() || `Dispatcher approved ${routeLabel} using the live route comparison.`;
      const trip = review.approvalTrip;
      const result = await api.approveAiAgentReview(trip.tripRoutingId, {
        tripId: trip.tripId, selectedRoute: routeId, approverComments: comments, expectedRevision: trip.revision,
        approvalProof: review.approvalProof, reviewAnswer: review.answer,
        routeEstimate: { distanceKm: selectedRoute.distanceKm, barrierCount: selectedRoute.barrierCount },
      });
      if (result.tripRouting.status !== 'APPROVED') throw new Error('FleetFlow did not confirm the route as APPROVED. No approval was recorded.');
      if (routeAdvisorRecommendation) setRouteAdvisorRecommendation({ ...routeAdvisorRecommendation, tripRouting: result.tripRouting });
      syncApprovedTrip(result.tripRouting);
      const approvalVerified = ' Oracle status verified as APPROVED.';
      const approvedAt = result.tripRouting.approvedAt ? ` Approved at ${new Date(result.tripRouting.approvedAt).toLocaleString()}.` : '';
      const embeddingNotice = result.markdownStatus === 'SAVED' && result.embeddingStatus === 'SAVED' ? ' The complete route Markdown is saved and vector indexed for Fleet Knowledge.' : result.markdownStatus === 'SAVED' ? ' The complete route Markdown is saved. Route information is being saved in the background for Fleet Knowledge.' : ' Route information is being saved in the background for Fleet Knowledge.';
      setToast(`${routeLabel} approved.${approvalVerified}${approvedAt}${embeddingNotice}`);
      setApprovalConfirmation(`${routeLabel} approved and saved to Trip Routing #${result.tripRouting.tripRoutingId}.${approvalVerified}${approvedAt}${embeddingNotice}`);
      return { tripRouting: result.tripRouting, markdownStatus: result.markdownStatus, embeddingStatus: result.embeddingStatus };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Decision could not be recorded';
      setToast(message);
      return { error: message };
    }
  }

  if (user === undefined) return <div className="loading-screen">
    <div className="brand-mark"><ShippingContainerTruckIcon className="shipping-container-truck-icon" /></div>
    {sessionCheckFailed ? <div>
      <p role="alert">FleetFlow couldn’t check your session.</p>
      <button className="approve-action" type="button" onClick={() => {
        setSessionCheckFailed(false);
        setSessionCheckAttempt((attempt) => attempt + 1);
      }}>Retry session check</button>
    </div> : <span role="status">Checking your secure FleetFlow session…</span>}
  </div>;
  if (!user) return <DdsLoginPage onAuthenticated={setUser} onThemeChange={setApplicationTheme} />;
  if (activePage === 'control-tower' && loading) return <div className="loading-screen"><div className="brand-mark"><ShippingContainerTruckIcon className="shipping-container-truck-icon" /></div><span>Loading scoped control tower…</span></div>;
  return <div className={`app-shell dds-app-${applicationTheme} ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
    <aside className="sidebar">
      <button className="sidebar-toggle" type="button" onClick={() => setSidebarCollapsed((collapsed) => !collapsed)} aria-label={sidebarCollapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!sidebarCollapsed}><span>{sidebarCollapsed ? '›' : '‹'}</span></button>
      <div className="brand"><span className="brand-mark"><ShippingContainerTruckIcon className="shipping-container-truck-icon" /></span><span className="brand-name">FleetFlow</span></div>
      <div className="sidebar-nav">
        {primaryNavItems.map((item) => <button type="button" className={`nav-item ${activePage === item.page ? 'active' : ''}`} key={item.page} title={sidebarCollapsed ? item.label : undefined} onClick={() => navigateTo(item.page)}><span className="nav-icon">{item.icon}</span><span className="nav-label">{item.label}</span></button>)}
        <div className="navigation-divider" aria-hidden="true" />
        <NavigationSection id="route-operator" icon={<RouteOperatorNavIcon kind="operator" />} label="Route Operator" active={activePage === 'control-tower' || activePage === 'fleet-knowledge' || showFleetKnowledgeChat} expanded={expandedMenus.routeOperator} sidebarCollapsed={sidebarCollapsed} onToggle={() => toggleMenu('routeOperator')} onSelect={navigateTo} items={[{ page: 'control-tower', label: 'Control Tower', icon: <RouteOperatorNavIcon kind="tower" /> }, { page: 'fleet-knowledge', label: 'Fleet knowledge', icon: <RouteOperatorNavIcon kind="knowledge" /> }]} activePage={activePage} />
        <NavigationSection id="route-dispatcher" icon={<NavigationGlyph kind="dispatch" />} label="Route Dispatcher" active={activePage === 'shipping-orders'} expanded={expandedMenus.routeDispatcher} sidebarCollapsed={sidebarCollapsed} onToggle={() => toggleMenu('routeDispatcher')} onSelect={navigateTo} items={[{ page: 'shipping-orders', label: 'Shipment Order', icon: <NavigationGlyph kind="trip" /> }]} activePage={activePage} />
        <div className="navigation-group administration-navigation"><button className={`nav-item navigation-parent ${activePage === 'shipping-route-selected' || isFleetPage(activePage) || isCrmPage(activePage) || isOmsPage(activePage) || activePage === 'cost-kpi' || activePage === 'risk-features' || isShippingAdministrationPage(activePage) ? 'active-parent' : ''}`} type="button" onClick={() => toggleMenu('administration')} aria-expanded={expandedMenus.administration} aria-controls="administration-subnav" title={sidebarCollapsed ? 'Administration navigation' : undefined}><span className="nav-icon"><NavigationGlyph kind="settings" /></span><span className="nav-label">Administration</span><span className="chevron">⌄</span></button>{expandedMenus.administration && <div className="navigation-subnav administration-subnav" id="administration-subnav">
          <NavigationSection id="fleet" icon={<NavigationGlyph kind="fleet" />} label="Fleet" active={isFleetPage(activePage) || activePage === 'shipping-route-selected'} expanded={expandedMenus.fleet} sidebarCollapsed={sidebarCollapsed} onToggle={() => toggleMenu('fleet')} onSelect={navigateTo} items={[{ page: 'fleet-overview', label: 'Fleet Overview', icon: <NavigationGlyph kind="overview" /> }, { page: 'customer-operator-assignments', label: 'Customer Operators Assignments', icon: <NavigationGlyph kind="users" /> }, { page: 'vehicle-positions', label: 'Vehicle Positions', icon: <NavigationGlyph kind="location" /> }, { page: 'driver-statuses', label: 'Driver Statuses', icon: <NavigationGlyph kind="driver" /> }, { page: 'iot-telemetry', label: 'IoT Telemetry', icon: <NavigationGlyph kind="telemetry" /> }, { page: 'shipping-route-selected', label: 'Route Approval', icon: <NavigationGlyph kind="route" /> }]} activePage={activePage} />
          <NavigationSection id="crm" icon={<NavigationGlyph kind="customer" />} label="CRM" active={isCrmPage(activePage)} expanded={expandedMenus.crm} sidebarCollapsed={sidebarCollapsed} onToggle={() => toggleMenu('crm')} onSelect={navigateTo} items={[{ page: 'customer-accounts', label: 'Customer Account', icon: <NavigationGlyph kind="customer" /> }, { page: 'customer-sales-orders', label: 'Sales Order', icon: <NavigationGlyph kind="orders" /> }]} activePage={activePage} />
          <NavigationSection id="oms" icon={<NavigationGlyph kind="package" />} label="OMS" active={isOmsPage(activePage)} expanded={expandedMenus.oms} sidebarCollapsed={sidebarCollapsed} onToggle={() => toggleMenu('oms')} onSelect={navigateTo} items={[{ page: 'sales-orders', label: 'Sales Orders', icon: <NavigationGlyph kind="orders" /> }, { page: 'order-lines', label: 'Order Lines', icon: <NavigationGlyph kind="status" /> }, { page: 'delivery-commitments', label: 'Delivery Commitments', icon: <NavigationGlyph kind="trip" /> }]} activePage={activePage} />
          <NavigationSection id="analytics" icon={<NavigationGlyph kind="analytics" />} label="Analytics" active={activePage === 'cost-kpi' || activePage === 'risk-features'} expanded={expandedMenus.analytics} sidebarCollapsed={sidebarCollapsed} onToggle={() => toggleMenu('analytics')} onSelect={navigateTo} items={[{ page: 'cost-kpi', label: 'Cost KPI', icon: <NavigationGlyph kind="analytics" /> }, { page: 'risk-features', label: 'Risk Features', icon: <RouteOperatorNavIcon kind="agent" /> }]} activePage={activePage} />
          <NavigationSection id="shipping" icon={<NavigationGlyph kind="dispatch" />} label="Shipping" active={isShippingAdministrationPage(activePage)} expanded={expandedMenus.shipping} sidebarCollapsed={sidebarCollapsed} onToggle={() => toggleMenu('shipping')} onSelect={navigateTo} items={[{ page: 'shipping-operating-locations', label: 'Operating locations', icon: <NavigationGlyph kind="location" /> }]} activePage={activePage} />
        </div>}</div>
      </div>
    </aside>
    <main className="main-content">
      {activePage === 'home' ? <ShippingLogisticsHome user={user} refreshToken={homeDashboardRefresh} onSignOut={signOut} onOpenControlTower={() => navigateTo('control-tower')} onOpenRoute={openHomeRoute} /> : activePage === 'fleet-knowledge' ? <FleetKnowledgeFeature onClose={() => navigateTo('home')} /> : activePage === 'flow-architecture' ? <FlowArchitecturePage /> : activePage === 'ai-agent-test' ? <FleetFlowTripStatusAgentTestPage /> : activePage === 'control-tower' ? <>
      <header className="page-header control-tower-page-header"><div><h1>Control Tower</h1><p>Real-time visibility and AI-powered exception management <span className="live"><i /> Live</span></p></div><div className="control-tower-header-right"><AccountSessionActions user={user} onSignOut={signOut} /></div></header>
      <section className="dashboard-grid control-workspace"><div className="map-workspace">
        <FeatureBoundary fallback={<div className="panel" role="alert">
          The route map could not load. You can still use the Dispatch Queue.
        </div>}>
          <Suspense fallback={<div className="panel" role="status">Loading route map…</div>}><RouteGuideMap trips={summary?.trips ?? NO_DEMO_TRIPS} selectedTrip={selectedTrip} selectedRouteId={routeSelector.activeRouteId} onRouteDetailsChange={setRouteDetails} onRouteSelectorChange={setRouteSelector} />
          </Suspense>
        </FeatureBoundary>
        <ControlTowerDispatchQueue dataset={dispatchQueue} loading={dispatchLoading} error={dispatchError} selectedTripRoutingId={selectedTripRouting?.tripRoutingId} onEditRoute={setEditingDispatchRoute} onSelect={selectDispatchTrip} onPrevious={() => setDispatchPage((page) => Math.max(0, page - 1))} onNext={() => setDispatchPage((page) => page + 1)} /></div><aside className="right-rail" id="route-rail"><FleetFlowRouteAgent trip={selectedTrip} routing={selectedTripRouting} assignment={selectedTripAssignment} assignmentError={driverDispatchStatusError} driverDispatchStatus={driverDispatchStatus} details={routeDetails} selector={routeSelector} routeAdvisorRecommendation={routeAdvisorRecommendation} approvalConfirmation={approvalConfirmation} onApprove={approveRoute} onRouteSelect={(routeId) => setRouteSelector((current) => ({ ...current, activeRouteId: routeId }))} onRouteAdvisorCompleted={saveRouteAdvisorResult} /></aside></section>
      </> : isCrmPage(activePage) ? <CrmDataPage page={activePage} /> : activePage === 'shipping-route-selected' ? <RouteSelectedPage /> : activePage === 'shipping-orders' ? <ShipmentOrdersPage refreshToken={approvedShipmentOrdersRefresh} onShipmentConfirmed={() => setHomeDashboardRefresh((value) => value + 1)} renderSummary={(record, close) => <TripSummaryMarkdownDialog record={record} onClose={close} />} /> : activePage === 'shipping-operating-locations' ? <OperatingLocationsPage /> : isShippingPage(activePage) ? <ShippingDataPage page={activePage} /> : isOmsPage(activePage) ? <OmsDataPage page={activePage} /> : isFleetPage(activePage) ? <FleetDataPage page={activePage} /> : <KpiDataPage page={activePage as KpiPage} />}
    </main>
    {showFleetKnowledgeChat && <FleetKnowledgeFeature onClose={() => setShowFleetKnowledgeChat(false)} />}
    {editingDispatchRoute && <DispatchRouteEditorDialog record={editingDispatchRoute} onClose={() => setEditingDispatchRoute(undefined)} onSaved={saveDispatchRoute} />}
    {toast && <button className="toast" onClick={() => setToast(undefined)}>{toast} <span>×</span></button>}
  </div>;
}

type LoginTheme = 'deep-blue' | 'oracle-redwood';
const LOGIN_THEME_STORAGE_KEY = 'fleetflow-login-theme';

function savedLoginTheme(): LoginTheme {
  try {
    // Migrate the former red-on-dark Redwood option to the balanced Oracle
    // Redwood theme. Deep Blue remains available as the alternate theme.
    return window.localStorage.getItem(LOGIN_THEME_STORAGE_KEY) === 'deep-blue' ? 'deep-blue' : 'oracle-redwood';
  } catch {
    return 'oracle-redwood';
  }
}

function DdsLoginPage({ onAuthenticated, onThemeChange }: { onAuthenticated: (user: DdsUser) => void; onThemeChange: (theme: LoginTheme) => void }) {
  const [theme, setTheme] = useState<LoginTheme>(savedLoginTheme);
  const [authenticationMode, setAuthenticationMode] = useState<'oci' | 'local-direct' | 'bypass'>('oci');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    void api.authenticationMode()
      .then((result) => { if (current) setAuthenticationMode(result.mode); })
      .catch(() => { /* Preserve the OCI sign-in fallback when the gateway is starting. */ });
    return () => { current = false; };
  }, []);

  function changeTheme(value: LoginTheme) {
    setTheme(value);
    onThemeChange(value);
    try {
      window.localStorage.setItem(LOGIN_THEME_STORAGE_KEY, value);
    } catch {
      // The chosen theme still applies for this visit if storage is unavailable.
    }
  }

  async function signInLocally(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const result = await api.localDirectLogin(username, password);
      setPassword('');
      onAuthenticated(result.user);
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : 'The local database sign-in could not be completed.');
    } finally {
      setSubmitting(false);
    }
  }

  return <main className={`dds-login dds-login-${theme}`}><div className="dds-login-content"><div className="dds-login-truck-scene" aria-hidden="true"><span className="dds-login-tree dds-login-tree-one" /><span className="dds-login-tree dds-login-tree-two" /><span className="dds-login-tree dds-login-tree-three" /><span className="dds-login-tree dds-login-tree-four" /><span className="dds-login-road" /><span className="dds-login-animated-truck"><span className="dds-login-truck-headlight" /><ShippingContainerTruckIcon className="dds-login-truck-icon" /></span></div><section className="dds-login-card">
    <div className="dds-login-topline"><span className="eyebrow">FLEETFLOW LIVE AI HUB</span><label className="dds-login-theme"><span>Appearance</span><select aria-label="Application appearance" value={theme} onChange={(event) => changeTheme(event.target.value as LoginTheme)}><option value="oracle-redwood">Oracle Redwood</option><option value="deep-blue">Deep Blue</option></select></label></div>
    <h1><LoginLockIcon className="dds-login-lock-icon" />Secure FleetFlow access</h1>
    {authenticationMode === 'local-direct' ? <><p className="dds-login-sign-in-intro">Sign in with your locally managed Oracle Deep Data Security account.</p><form className="dds-local-login-form" onSubmit={(event) => void signInLocally(event)}><label>Email<input type="email" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="operator1@mail.com" required disabled={submitting} /></label><label>Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required disabled={submitting} /></label>{error && <p className="dds-login-error" role="alert">{error}</p>}<button className="approve-action" type="submit" disabled={submitting}>{submitting ? 'Signing in…' : 'Sign in'}</button></form><small>Your password is used only to establish the direct local Oracle session and is not stored in the browser.</small></> : <><p>Sign in with OCI IAM to access FleetFlow. Oracle Deep Data Security limits access to your assigned customers and trips.</p><button className="approve-action" type="button" onClick={() => window.location.assign('/auth/login')}>Sign in with OCI IAM</button><small>Your database access token and user token remain on the server.</small></>}
  </section></div></main>;
}

function FleetFlowTripStatusAgentTestPage() {
  const [tripId, setTripId] = useState('FF-RND-B31F10C6D0E74104-ZKZSOLGSXT');
  const [newTrips, setNewTrips] = useState<TripRoutingRecord[]>([]);
  const [tripOptionsLoading, setTripOptionsLoading] = useState(true);
  const [tripOptionsError, setTripOptionsError] = useState('');
  const [response, setResponse] = useState<FleetFlowTripStatusAgentResponse>();
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let current = true;
    setTripOptionsLoading(true);
    setTripOptionsError('');
    void api.routeSelected().then((dataset) => {
      if (!current) return;
      const records = dataset.records
        .filter((record) => record.status === 'NEW')
        .sort((left, right) => right.shipmentAt.localeCompare(left.shipmentAt));
      setNewTrips(records);
      setTripId((selectedId) => records.some((record) => record.tripId === selectedId) ? selectedId : records[0]?.tripId ?? '');
    }).catch((requestError: unknown) => {
      if (current) setTripOptionsError(requestError instanceof Error ? requestError.message : 'NEW FleetFlow trip IDs could not be loaded.');
    }).finally(() => { if (current) setTripOptionsLoading(false); });
    return () => { current = false; };
  }, []);

  function selectTrip(nextTripId: string) {
    setTripId(nextTripId);
    setResponse(undefined);
    setError('');
  }

  async function runAgent(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const requestedTripId = tripId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(requestedTripId)) {
      setResponse(undefined);
      setError('Enter a valid FleetFlow trip ID.');
      return;
    }
    setRunning(true);
    setError('');
    setResponse(undefined);
    try {
      const result = await api.fleetFlowTripStatusAgent(requestedTripId);
      if (result.status !== 'COMPLETED' || result.tripId !== requestedTripId || !result.answer.trim()) throw new Error('The AI Agent returned an incomplete trip-status response.');
      setResponse(result);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The FleetFlow Trip Status Agent could not run.');
    } finally {
      setRunning(false);
    }
  }

  return <section className="crm-page ai-agent-test-page">
    <header className="page-header crm-page-header"><div><span className="eyebrow">ADMINISTRATION · ORACLE AI AGENT</span><h1>AI Agent Test</h1><p>Run <code>FLEETFLOW_TRIP_STATUS_AGENT</code> for a trip and inspect its unrendered Markdown response.</p></div></header>
    <section className="panel ai-agent-test-panel">
      <div className="section-title"><div><h2>Trip status report</h2><p>This is a read-only test of <code>FLEETFLOW_TRIP_STATUS_TEAM</code>. The response below is raw Markdown, not rendered HTML.</p></div></div>
      <form className="ai-agent-test-form" onSubmit={runAgent}>
        <label><span>FleetFlow trip ID · NEW status</span><select value={tripId} onChange={(event) => selectTrip(event.target.value)} aria-describedby="ai-agent-test-help" disabled={running || tripOptionsLoading || !newTrips.length}>{tripOptionsLoading ? <option>Loading NEW trip IDs…</option> : !newTrips.length ? <option>No NEW trip IDs are available</option> : newTrips.map((record) => <option key={record.tripId} value={record.tripId}>{record.tripId}</option>)}</select></label>
        <button className="approve-action" type="submit" disabled={running || tripOptionsLoading || !tripId}>{running ? 'Running AI Agent…' : 'Run AI Agent'}</button>
      </form>
      <p className="ai-agent-test-help" id="ai-agent-test-help">Only Oracle Trip Routing records with status <code>NEW</code> are available. The run may take several minutes while the team gathers live evidence.</p>
      {tripOptionsError && <div className="ai-agent-test-state error" role="alert"><b>NEW trip IDs could not be loaded</b><p>{tripOptionsError}</p></div>}
      {running && <div className="ai-agent-test-state" role="status" aria-live="polite"><span className="route-advisor-running" aria-hidden="true">◌</span>FLEETFLOW_TRIP_STATUS_TEAM is generating the raw Markdown report…</div>}
      {error && <div className="ai-agent-test-state error" role="alert"><b>AI Agent test failed</b><p>{error}</p></div>}
      {response && <section className="ai-agent-test-result" aria-live="polite"><div className="ai-agent-test-result-heading"><div><span className="eyebrow">RAW MARKDOWN OUTPUT</span><h2>{response.tripId}</h2></div><b className="fresh-badge">● COMPLETED</b></div><pre className="ai-agent-raw-markdown" aria-label="Raw Markdown response from FleetFlow Trip Status Agent">{response.answer}</pre><small>FLEETFLOW_TRIP_STATUS_TEAM · Correlation ID {response.correlationId}</small></section>}
    </section>
  </section>;
}

function ControlTowerDispatchQueue({ dataset, loading, error, selectedTripRoutingId, onEditRoute, onSelect, onPrevious, onNext }: { dataset?: DispatchQueueDataset; loading: boolean; error: string; selectedTripRoutingId?: number; onEditRoute: (record: TripRoutingRecord) => void; onSelect: (record: TripRoutingRecord) => void; onPrevious: () => void; onNext: () => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const records = dataset?.records ?? [];
  const hasPrevious = Boolean(dataset?.page);
  const hasNext = Boolean(dataset && (dataset.page + 1) * dataset.pageSize < dataset.totalCount);
  return <section className={`dispatch-panel panel dispatch-queue-panel ${collapsed ? 'collapsed' : ''}`}>
    <div className="section-title"><div><h2>Dispatch Queue <b className="count-badge">{dataset?.totalCount ?? 0}</b></h2><p>Latest NEW Oracle Trip Routing records awaiting review.</p></div><div className="panel-header-actions"><small>{dataset ? 'Page ' + (dataset.page + 1) : 'Loading records'}</small><button className="panel-collapse-button" type="button" onClick={() => setCollapsed((value) => !value)} aria-expanded={!collapsed}>{collapsed ? '⌄ Expand' : '⌃ Collapse'}</button></div></div>
    {collapsed ? <div className="dispatch-queue-collapsed">Queue collapsed · {dataset?.totalCount ?? 0} NEW records available.</div> : loading ? <div className="dispatch-queue-state">Loading current Dispatch Queue records…</div> : error ? <div className="dispatch-queue-state error"><b>Unable to load the Dispatch Queue</b><p>{error}</p></div> : <><div className="table-wrap dispatch-queue-table-wrap"><table><thead><tr><th>Trip</th><th>Source → Destination</th><th>Customer</th><th>Driver</th><th>Equipment</th><th>Shipment date</th><th>Actions</th></tr></thead><tbody>{records.map((record) => <tr key={record.tripRoutingId} className={selectedTripRoutingId === record.tripRoutingId ? 'dispatch-row selected' : 'dispatch-row'} onClick={() => onSelect(record)}><td><b className="dispatch-trip-id">Trip #{record.tripRoutingId}</b></td><td>{record.source} <span className="arrow">→</span> {record.destination}</td><td>{record.customerName}</td><td>{record.driverName}</td><td>{record.equipmentName}{record.equipmentTimeSensitive === 'Y' && <small className="time-sensitive">Time-sensitive</small>}</td><td>{new Date(record.shipmentAt).toLocaleString()}</td><td><div className="dispatch-route-actions"><button className="dispatch-route-edit-button" type="button" onClick={(event) => { event.stopPropagation(); onEditRoute(record); }}>Edit route</button></div></td></tr>)}</tbody></table>{!records.length && <div className="dispatch-queue-state">No NEW Trip Routing records are awaiting review.</div>}</div><nav className="dispatch-queue-pagination" aria-label="Dispatch Queue pagination"><span>{dataset ? 'Showing ' + (dataset.page * dataset.pageSize + (records.length ? 1 : 0)) + '–' + (dataset.page * dataset.pageSize + records.length) + ' of ' + dataset.totalCount : '—'}</span><div><button type="button" onClick={onPrevious} disabled={!hasPrevious}>‹ Previous</button><button type="button" onClick={onNext} disabled={!hasNext}>Next ›</button></div></nav></>}
  </section>;
}

function DispatchRouteEditorDialog({ record, onClose, onSaved }: { record: TripRoutingRecord; onClose: () => void; onSaved: (record: TripRoutingRecord) => void }) {
  const [locations, setLocations] = useState<OperatingLocationRecord[]>([]);
  const [source, setSource] = useState(record.source);
  const [destination, setDestination] = useState(record.destination);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    setLoading(true); setError('');
    void api.operatingLocations().then((dataset) => {
      if (current) setLocations(dataset.records);
    }).catch((requestError: unknown) => {
      if (current) setError(requestError instanceof Error ? requestError.message : 'Operating Locations could not be loaded.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, []);

  const locationOptions = [...new Set(locations.flatMap((location) => [location.originRegion, location.destinationRegion]))].sort((left, right) => left.localeCompare(right));
  const sourceOptions = locationOptions.includes(record.source) ? locationOptions : [record.source, ...locationOptions];
  const destinationOptions = locationOptions.includes(record.destination) ? locationOptions : [record.destination, ...locationOptions];

  async function saveRoute(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || loading || !source || !destination) return;
    if (source === destination) { setError('Choose different source and destination locations.'); return; }
    setSaving(true); setError('');
    try {
      const result = await api.updateRouteSelected(record.tripRoutingId, {
        source,
        destination,
        routeCustomerId: record.routeCustomerId,
        routeDriverId: record.routeDriverId,
        equipmentId: record.equipmentId,
        equipmentQuantity: record.equipmentQuantity,
        equipmentTimeSensitive: record.equipmentTimeSensitive === 'Y' ? 'Y' : 'N',
        expectedRevision: record.revision,
      });
      onSaved(result.record);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'The dispatch route could not be updated.'); }
    finally { setSaving(false); }
  }

  return <ModalDialog labelledBy="dispatch-route-editor-title" className="dispatch-route-editor-backdrop" onClose={onClose}>
    <section className="workbench dispatch-route-editor">
      <header className="workbench-header"><div><span className="eyebrow">DISPATCH QUEUE · EDIT ROUTE</span><h2 id="dispatch-route-editor-title">{record.tripId}</h2><p>Choose a new origin and destination from Oracle Operating Locations.</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close route editor">×</button></header>
      <form className="dispatch-route-editor-form" onSubmit={saveRoute}>
        <div className="dispatch-route-editor-context"><span>Routing #{record.tripRoutingId}</span><b>{record.customerName}</b><span>{record.equipmentName}</span></div>
        {loading ? <div className="dispatch-route-editor-state" role="status">Loading Operating Locations…</div> : <div className="dispatch-route-location-grid"><label><span>Source location</span><select value={source} onChange={(event) => setSource(event.target.value)} disabled={saving || !sourceOptions.length}>{sourceOptions.map((location) => <option key={location} value={location}>{location}</option>)}</select></label><span className="dispatch-route-arrow" aria-hidden="true">→</span><label><span>Destination location</span><select value={destination} onChange={(event) => setDestination(event.target.value)} disabled={saving || !destinationOptions.length}>{destinationOptions.map((location) => <option key={location} value={location}>{location}</option>)}</select></label></div>}
        {!loading && !locationOptions.length && <div className="dispatch-route-editor-state error" role="alert">No Operating Locations are available to select.</div>}
        {error && <div className="dispatch-route-editor-state error" role="alert">{error}</div>}
        <footer className="workbench-actions"><button className="reject-action" type="button" onClick={onClose} disabled={saving}>Cancel</button><button className="approve-action" type="submit" disabled={saving || loading || !locationOptions.length}>{saving ? 'Saving route…' : 'Save route'}</button></footer>
      </form>
    </section>
  </ModalDialog>;
}

function ShipmentOrderPieChart({ newTrips, approvedForShipment, shipmentConfirmed, heldTrips }: { newTrips: number; approvedForShipment: number; shipmentConfirmed: number; heldTrips: number }) {
  const total = newTrips + approvedForShipment + shipmentConfirmed + heldTrips;
  const newShare = total ? newTrips / total * 100 : 0;
  const approvedShare = total ? approvedForShipment / total * 100 : 0;
  const confirmedShare = total ? shipmentConfirmed / total * 100 : 0;
  const heldShare = total ? heldTrips / total * 100 : 0;
  const approvedOffset = -newShare;
  const confirmedOffset = -(newShare + approvedShare);
  const heldOffset = -(newShare + approvedShare + confirmedShare);
  return <section className="analytics-chart home-status-pie" aria-label="Shipment order status distribution"><div className="analytics-chart-heading"><div><h3>Shipment order status</h3><p>New, approved, confirmed, and on-hold trips</p></div></div>{total ? <div className="home-status-pie-content"><svg viewBox="0 0 120 120" role="img" aria-label={`${newTrips} new trips, ${approvedForShipment} approved for shipment, ${shipmentConfirmed} shipment confirmed, and ${heldTrips} on hold`}><title>Shipment order status distribution</title><g className="home-status-pie-depth" aria-hidden="true"><circle className="home-status-pie-new" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${newShare} ${100 - newShare}`} /><circle className="home-status-pie-approved" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${approvedShare} ${100 - approvedShare}`} strokeDashoffset={approvedOffset} /><circle className="home-status-pie-confirmed" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${confirmedShare} ${100 - confirmedShare}`} strokeDashoffset={confirmedOffset} /><circle className="home-status-pie-hold" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${heldShare} ${100 - heldShare}`} strokeDashoffset={heldOffset} /></g><circle className="home-status-pie-track" cx="60" cy="60" r="42" pathLength="100" /><circle className="home-status-pie-new" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${newShare} ${100 - newShare}`} /><circle className="home-status-pie-approved" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${approvedShare} ${100 - approvedShare}`} strokeDashoffset={approvedOffset} /><circle className="home-status-pie-confirmed" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${confirmedShare} ${100 - confirmedShare}`} strokeDashoffset={confirmedOffset} /><circle className="home-status-pie-hold" cx="60" cy="60" r="42" pathLength="100" strokeDasharray={`${heldShare} ${100 - heldShare}`} strokeDashoffset={heldOffset} /><text x="60" y="56" textAnchor="middle">{total}</text><text x="60" y="69" textAnchor="middle">trips</text></svg><div className="home-status-pie-legend"><span><i className="new" />New trips <b>{newTrips}</b></span><span><i className="approved" />Approved for shipment <b>{approvedForShipment}</b></span><span><i className="confirmed" />Shipment confirmed <b>{shipmentConfirmed}</b></span><span><i className="hold" />On hold <b>{heldTrips}</b></span></div></div> : <p className="analytics-empty">No shipment orders are available.</p>}</section>;
}

function OperatorRoutes({ routes, onOpenRoute, onMore, moreLoading }: { routes: TripRoutingRecord[]; onOpenRoute: (route: TripRoutingRecord) => void; onMore?: () => void; moreLoading: boolean }) {
  return <section className="analytics-chart home-operator-routes" aria-label="Your routes"><div className="analytics-chart-heading"><div><h3>Your routes</h3><p>NEW routes assigned to your operator account. Select a route to open it in Control Tower; the latest route appears last.</p></div></div>{routes.length ? <ol>{routes.map((route) => <li key={route.tripRoutingId}><button className="dashboard-operator-route" type="button" onClick={() => onOpenRoute(route)} aria-label={`Open Trip #${route.tripRoutingId} in Control Tower`}><div><b>Trip #{route.tripRoutingId}</b><strong>{route.source} <span aria-hidden="true">→</span> {route.destination}</strong><small>{route.equipmentName} · Updated {new Date(route.updatedAt ?? route.shipmentAt).toLocaleString()}</small></div><span className={`route-status ${route.status.toLowerCase()}`}>{route.status}</span></button></li>)}</ol> : <p className="analytics-empty">No NEW routes are assigned to your operator account.</p>}{onMore && <button className="outline-button" type="button" disabled={moreLoading} onClick={onMore}>{moreLoading ? 'Loading…' : 'Load more routes'}</button>}</section>;
}

function ShippingLogisticsHome({ user, refreshToken, onOpenControlTower, onOpenRoute, onSignOut }: { user: DdsUser; refreshToken: number; onOpenControlTower: () => void; onOpenRoute: (route: TripRoutingRecord) => void; onSignOut: () => void }) {
  const { dashboard, loading, moreLoading, error, refreshDashboard, loadMoreRoutes } = useOperatorDashboard(refreshToken);
  const priorityLanes = dashboard?.priorityLanes.map((lane) => ({ label: `${lane.source} → ${lane.destination}`, value: lane.approvalRate, note: `${lane.approvedCount} of ${lane.shipmentCount} approved` })) ?? [];
  const topEquipment = dashboard?.topEquipment.map((equipment) => ({ label: equipment.equipmentName, value: equipment.unitsShipped, note: `${equipment.shipmentOrderCount} approved orders` })) ?? [];
  const operatorRoutes = dashboard?.operatorRoutes ?? [];
  const newTrips = dashboard?.newTrips ?? operatorRoutes.length;
  const approvedUnconfirmedTrips = dashboard?.approvedUnconfirmedTrips ?? 0;
  const confirmedTrips = dashboard?.confirmedTrips ?? 0;
  const heldTrips = dashboard?.heldTrips ?? 0;
  const dashboardDataLabel = dashboard ? `Oracle Deep Data Security · refreshed ${new Date(dashboard.fetchedAt).toLocaleString()}` : 'Oracle Deep Data Security · loading operator-scoped trips';
  return <section className="crm-page home-dashboard">
    <header className="page-header home-dashboard-header"><div><span className="eyebrow">FLEETFLOW HOME</span><h1>Shipment order overview</h1><p>Your shipment orders are queried in the signed-in Oracle Deep Data Security context.</p></div><div className="home-dashboard-header-right"><AccountSessionActions user={user} onSignOut={onSignOut} className="home-session-header" /><div className="home-dashboard-actions"><small>{dashboardDataLabel}</small><button className="outline-button" type="button" onClick={() => { void refreshDashboard(); }} disabled={loading}>↻ &nbsp; {loading ? 'Refreshing…' : 'Refresh data'}</button><button className="outline-button" type="button" onClick={onOpenControlTower}>Open Control Tower →</button></div></div></header>
    {error && <div className="crm-state error" role="alert"><b>Unable to load your Shipment order overview</b><p>{error}</p></div>}
    <section className="home-overview panel" aria-label="Shipment order overview">
      {loading && !dashboard ? <div className="home-overview-loading" role="status">Loading operator-scoped shipment orders…</div> : dashboard && <div className="home-overview-content">
        <section className="executive-analytics home-executive"><div className="analytics-section-heading"><div><span className="eyebrow">OPERATOR-SCOPED SHIPMENT DATA</span><h3>Shipment order overview</h3></div><small>{dashboardDataLabel}</small></div><div className="executive-metric-grid home-dashboard-metrics"><ExecutiveMetric label="New trips" value={formatNumber(newTrips, 0)} detail="Awaiting route approval" /><ExecutiveMetric label="Approved but not confirmed" value={formatNumber(approvedUnconfirmedTrips, 0)} detail="Approved for shipment" /><ExecutiveMetric label="Approved and confirmed trips" value={formatNumber(confirmedTrips, 0)} detail="Shipment confirmed" /><ExecutiveMetric label="Trips on hold" value={formatNumber(heldTrips, 0)} detail="Dispatcher hold" /></div></section>
        <section className="analytics-chart-grid home-dashboard-charts"><HorizontalBarChart className="home-priority-bars" title="Priority lane performance" detail="Approved shipment rate by your active lane" items={priorityLanes} format={(value) => `${value.toFixed(1)}%`} /><ShipmentOrderPieChart newTrips={newTrips} approvedForShipment={approvedUnconfirmedTrips} shipmentConfirmed={confirmedTrips} heldTrips={heldTrips} /></section>
        <section className="analytics-chart-grid home-dashboard-charts"><HorizontalBarChart className="home-equipment-bars" title="Top equipment shipped" detail="Approved equipment units in your shipment orders" items={topEquipment} format={(value) => formatNumber(value, 0)} /><OperatorRoutes routes={operatorRoutes} onOpenRoute={onOpenRoute} moreLoading={moreLoading || loading} onMore={dashboard.operatorRoutesHasMore ? () => { void loadMoreRoutes(); } : undefined} /></section>
      </div>}
    </section>
  </section>;
}

const flowArchitectureDiagrams = [
  { title: 'DDS role-based use cases', fileName: 'fleetflow-dds-use-cases-v2.svg', source: new URL('../design/diagrams/fleetflow-dds-use-cases-v2.svg', import.meta.url).href },
  { title: 'Route decision state flow', fileName: 'fleetflow-route-state-v2.svg', source: new URL('../design/diagrams/fleetflow-route-state-v2.svg', import.meta.url).href },
  { title: 'Standalone local DDS architecture', fileName: 'fleetflow-dds-architecture-v2.svg', source: new URL('../design/diagrams/fleetflow-dds-architecture-v2.svg', import.meta.url).href },
];

function FlowArchitecturePage() {
  return <section className="flow-architecture-page">
    <header className="page-header flow-architecture-header"><div><span className="eyebrow">FLEETFLOW AI · REFERENCE</span><h1>Flow &amp; Architecture</h1><p>Role-based use cases, route state flow, and standalone Deep Data Security architecture.</p></div></header>
    <div className="flow-architecture-stack">{flowArchitectureDiagrams.map((diagram, index) => <figure className="panel flow-architecture-card" key={diagram.fileName}><figcaption><span className="eyebrow">DIAGRAM {String(index + 1).padStart(2, '0')}</span><h2>{diagram.title}</h2><small>{diagram.fileName}</small></figcaption><img src={diagram.source} alt={diagram.title} loading={index === 0 ? 'eager' : 'lazy'} /></figure>)}</div>
  </section>;
}

function NavigationSection({ id, icon, label, active, expanded, sidebarCollapsed, onToggle, onSelect, items, activePage }: { id: NavigationSectionId; icon: ReactNode; label: string; active: boolean; expanded: boolean; sidebarCollapsed: boolean; onToggle: () => void; onSelect: (page: AppPage) => void; items: NavigationItem[]; activePage: AppPage }) {
  return <div className={`navigation-group ${id}-navigation`}><button className={`nav-item navigation-parent ${active ? 'active-parent' : ''}`} type="button" onClick={onToggle} aria-expanded={expanded} aria-controls={`${id}-subnav`} title={sidebarCollapsed ? `${label} navigation` : undefined}><span className="nav-icon">{icon}</span><span className="nav-label">{label}</span><span className="chevron">⌄</span></button>{expanded && <div className="navigation-subnav" id={`${id}-subnav`}>{items.map((item) => <button type="button" className={`nav-item navigation-subitem navigation-item-${item.page} ${activePage === item.page ? 'active' : ''}`} key={item.page} title={sidebarCollapsed ? item.label : undefined} onClick={() => onSelect(item.page)}><span className="nav-icon">{item.icon ?? <NavigationGlyph kind="status" />}</span><span className="nav-label">{item.label}</span></button>)}</div>}</div>;
}

function CrmDataPage({ page }: { page: CrmPage }) {
  const isAccountPage = page === 'customer-accounts';
  const [requestId, setRequestId] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const title = isAccountPage ? 'Customer Account' : 'Sales Order';
  const description = isAccountPage ? 'Customer account master records from Azure SQL.' : 'Sales order records from the Azure SQL sales_order table.';
  const columns = isAccountPage
    ? [{ key: 'customer_id', label: 'Customer ID' }, { key: 'name', label: 'Customer Name' }, { key: 'region_code', label: 'Region' }, { key: 'status', label: 'Status' }, { key: 'created_at', label: 'Created At' }]
    : [{ key: 'order_id', label: 'Order ID' }, { key: 'customer_id', label: 'Customer ID' }, { key: 'order_status', label: 'Order Status' }, { key: 'created_at', label: 'Created At' }];

  const { dataset, loading, error, page: selectedPage, setPage: setCurrentPage } = useCatalogPage(isAccountPage ? '/crm/customer-accounts' : '/crm/sales-orders', searchTerm, requestId);
  const totalCount = dataset?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / DATA_PAGE_SIZE));
  const firstRecord = (selectedPage - 1) * DATA_PAGE_SIZE;
  const visibleRecords = dataset?.records ?? [];

  return <section className="crm-page">
    <header className="page-header crm-page-header"><div><span className="eyebrow">CRM</span><h1>{title}</h1><p>{description}</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)}>↻ &nbsp; Refresh data</button></header>
    <div className="crm-source-bar"><span><b>Azure SQL</b> · {dataset?.source ?? 'AZURE_SQL_LINK'}</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>
    <section className="panel crm-data-panel">
      <div className="section-title"><div><h2>{title} records {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>{isAccountPage ? 'Customer account records are read-only.' : 'Sales orders are read-only.'}</p></div></div>
      <div className="crm-table-toolbar"><label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} maxLength={160} onChange={(event) => { setSearchTerm(event.target.value); setCurrentPage(1); }} placeholder={`Search ${title.toLowerCase()} records`} aria-label={`Search ${title} records`} /></label><span className="crm-result-summary">{loading ? 'Loading records…' : totalCount ? `Showing ${firstRecord + 1}–${Math.min(firstRecord + DATA_PAGE_SIZE, totalCount)} of ${totalCount}` : 'No matching records'} · 10 per page</span></div>{loading ? <div className="crm-state" role="status">Loading Azure SQL records…</div> : error && !dataset ? <div className="crm-state error" role="alert"><b>Unable to load CRM data</b><p>{error}</p></div> : <>{error && <div className="crm-state error" role="alert"><b>Unable to load CRM data</b><p>{error}</p></div>}<div className="table-wrap crm-table-wrap"><table className="crm-table"><thead><tr>{columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead><tbody>{visibleRecords.map((record, index) => <tr key={String(record[columns[0].key] ?? firstRecord + index)}>{columns.map((column) => <td key={column.key}>{formatCrmValue(record[column.key])}</td>)}</tr>)}</tbody></table>{dataset?.rowCount === 0 ? <div className="crm-state">No records were returned from Azure SQL.</div> : totalCount === 0 && <div className="crm-state">No records match “{searchTerm}”.</div>}</div><nav className="crm-pagination" aria-label={`${title} pagination`}><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => setCurrentPage(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => setCurrentPage(selectedPage + 1)} disabled={!dataset?.nextCursor}>Next ›</button></div></nav></>}
    </section>
  </section>;
}

const OMS_PAGE_PROFILES: Record<OmsPage, { title: string; description: string; columns: Array<{ key: string; label: string }>; path: string }> = {
  'sales-orders': { title: 'Sales Orders', description: 'Customer orders and fulfillment status from Azure SQL OMS.', columns: [{ key: 'order_id', label: 'Order ID' }, { key: 'customer_id', label: 'Customer ID' }, { key: 'order_status', label: 'Order Status' }, { key: 'created_at', label: 'Created At' }], path: '/oms/sales-orders' },
  'order-lines': { title: 'Order Lines', description: 'Equipment requirements and quantities for OMS sales orders.', columns: [{ key: 'order_line_id', label: 'Order Line ID' }, { key: 'order_id', label: 'Order ID' }, { key: 'quantity', label: 'Quantity' }, { key: 'equipment_type', label: 'Equipment Type' }], path: '/oms/order-lines' },
  'delivery-commitments': { title: 'Delivery Commitments', description: 'Promised delivery windows and service-level references from Azure SQL OMS.', columns: [{ key: 'commitment_id', label: 'Commitment ID' }, { key: 'order_id', label: 'Order ID' }, { key: 'window_start', label: 'Window Start' }, { key: 'window_end', label: 'Window End' }, { key: 'penalty_ref', label: 'Penalty Reference' }, { key: 'source_version', label: 'Source Version' }], path: '/oms/delivery-commitments' },
};

const SHIPPING_PAGE_PROFILES: Record<Exclude<ShippingPage, 'shipping-orders' | 'shipping-route-selected' | 'shipping-operating-locations'>, { title: string; description: string; columns: Array<{ key: string; label: string }>; load: () => Promise<CrmDataset> }> = {
  'shipping-inventory': { title: 'Inventory', description: 'Available order inventory from the FleetFlow Oracle source master.', columns: [{ key: 'availability_id', label: 'Availability ID' }, { key: 'order_id', label: 'Order ID' }, { key: 'available_qty', label: 'Available Quantity' }, { key: 'available_at', label: 'Available At' }, { key: 'source_version', label: 'Source Version' }], load: api.shippingInventory },
};

function ShippingDataPage({ page }: { page: Exclude<ShippingPage, 'shipping-orders' | 'shipping-route-selected' | 'shipping-operating-locations'> }) {
  const profile = SHIPPING_PAGE_PROFILES[page];
  const [dataset, setDataset] = useState<CrmDataset>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [requestId, setRequestId] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    let current = true;
    setLoading(true); setError(''); setSearchTerm(''); setCurrentPage(1);
    void profile.load().then((response) => { if (current) setDataset(response); }).catch((requestError: unknown) => {
      if (current) setError(requestError instanceof Error ? requestError.message : 'Shipping data could not be loaded.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [page, profile, requestId]);

  const searchText = searchTerm.trim().toLowerCase();
  const filteredRecords = (dataset?.records ?? []).filter((record) => !searchText || profile.columns.some((column) => formatCrmValue(record[column.key]).toLowerCase().includes(searchText)));
  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / DATA_PAGE_SIZE));
  const selectedPage = Math.min(currentPage, totalPages);
  const firstRecord = (selectedPage - 1) * DATA_PAGE_SIZE;
  const visibleRecords = filteredRecords.slice(firstRecord, firstRecord + DATA_PAGE_SIZE);

  return <section className="crm-page shipping-page">
    <header className="page-header crm-page-header"><div><span className="eyebrow">SHIPPING</span><h1>{profile.title}</h1><p>{profile.description}</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)}>↻ &nbsp; Refresh data</button></header>
    <div className="crm-source-bar shipping-source-bar"><span><b>Oracle Autonomous AI Database</b> · {dataset?.source ?? 'FLEETFLOWUSER'}</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>
    <section className="panel crm-data-panel">
      <div className="section-title"><div><h2>{profile.title} {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>First 20 Oracle source-master records loaded through the FleetFlow API.</p></div></div>
      {loading ? <div className="crm-state" role="status">Loading Oracle shipping records…</div> : error ? <div className="crm-state error" role="alert"><b>Unable to load Shipping data</b><p>{error}</p></div> : <><div className="crm-table-toolbar"><label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} onChange={(event) => { setSearchTerm(event.target.value); setCurrentPage(1); }} placeholder={`Search ${profile.title.toLowerCase()}`} aria-label={`Search ${profile.title}`} /></label><span className="crm-result-summary">{filteredRecords.length ? `Showing ${firstRecord + 1}–${Math.min(firstRecord + DATA_PAGE_SIZE, filteredRecords.length)} of ${filteredRecords.length}` : 'No matching records'} · 10 per page</span></div><div className="table-wrap crm-table-wrap"><table className="crm-table"><thead><tr>{profile.columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead><tbody>{visibleRecords.map((record, index) => <tr key={String(record[profile.columns[0].key] ?? firstRecord + index)}>{profile.columns.map((column) => <td key={column.key}>{formatCrmValue(record[column.key])}</td>)}</tr>)}</tbody></table>{dataset?.records.length === 0 ? <div className="crm-state">No records were returned from the Oracle source master.</div> : filteredRecords.length === 0 && <div className="crm-state">No records match “{searchTerm}”.</div>}</div><nav className="crm-pagination" aria-label={`${profile.title} pagination`}><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => setCurrentPage(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => setCurrentPage(selectedPage + 1)} disabled={selectedPage === totalPages}>Next ›</button></div></nav></>}
    </section>
  </section>;
}

type RouteSelectedEdit = Pick<TripRoutingRecord, 'source' | 'destination' | 'routeCustomerId' | 'routeDriverId' | 'equipmentId' | 'equipmentQuantity' | 'shipmentAt'> & {
  equipmentTimeSensitive: 'Y' | 'N';
  status: 'NEW' | 'RECOMMENDED' | 'APPROVED';
};
type RouteSelectedBulkEdit = {
  source: string;
  destination: string;
  routeCustomerId: string;
  routeDriverId: string;
  equipmentId: string;
  equipmentQuantity: string;
  equipmentTimeSensitive: '' | 'Y' | 'N';
  shipmentAt: string;
  status: '' | 'NEW' | 'RECOMMENDED' | 'APPROVED';
};

const emptyRouteSelectedBulkEdit = (): RouteSelectedBulkEdit => ({ source: '', destination: '', routeCustomerId: '', routeDriverId: '', equipmentId: '', equipmentQuantity: '', equipmentTimeSensitive: '', shipmentAt: '', status: '' });


function selectedRouteRevisions(dataset: TripRoutingDataset | undefined, ids: Set<number>) {
  const records = dataset?.records.filter(record => ids.has(record.tripRoutingId)) ?? [];
  if (records.length !== ids.size || records.some(record => !record.revision)) {
    throw new Error('Refresh the Trip Routing list and select the records again.');
  }
  return Object.fromEntries(records.map(record => [record.tripRoutingId, record.revision]));
}

function RouteSelectedPage() {
  const [dataset, setDataset] = useState<TripRoutingDataset>();
  const [referenceOptions, setReferenceOptions] = useState<TripRoutingReferenceOptions>();
  const [editing, setEditing] = useState<TripRoutingRecord>();
  const [viewingTripSummary, setViewingTripSummary] = useState<TripRoutingRecord>();
  const [editForm, setEditForm] = useState<RouteSelectedEdit>();
  const [bulkEditForm, setBulkEditForm] = useState<RouteSelectedBulkEdit>();
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [requestId, setRequestId] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    let current = true;
    setLoading(true); setError(''); setNotice(''); setSearchTerm(''); setCurrentPage(1); setEditing(undefined); setEditForm(undefined); setBulkEditForm(undefined); setViewingTripSummary(undefined); setSelectedIds(new Set());
    void Promise.all([api.routeSelected(), api.routeSelectedOptions()]).then(([records, options]) => {
      if (current) { setDataset(records); setReferenceOptions(options); }
    }).catch((requestError: unknown) => {
      if (current) setError(requestError instanceof Error ? requestError.message : 'Trip Routing data could not be loaded.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [requestId]);

  function beginEdit(record: TripRoutingRecord) {
    setBulkEditForm(undefined);
    setEditing(record);
    setEditForm({
      source: record.source,
      destination: record.destination,
      routeCustomerId: record.routeCustomerId,
      routeDriverId: record.routeDriverId,
      equipmentId: record.equipmentId,
      equipmentQuantity: record.equipmentQuantity,
      equipmentTimeSensitive: record.equipmentTimeSensitive === 'Y' ? 'Y' : 'N',
      shipmentAt: dateTimeLocal(record.shipmentAt),
      status: ['NEW', 'RECOMMENDED', 'APPROVED'].includes(record.status) ? record.status as RouteSelectedEdit['status'] : 'RECOMMENDED',
    });
    setNotice(''); setError('');
  }

  async function saveEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !editForm) return;
    setSaving(true); setError('');
    try {
      const result = await api.updateRouteSelected(editing.tripRoutingId, { ...editForm, shipmentAt: shipmentTimeForSave(editForm.shipmentAt, editing.shipmentAt), expectedRevision: editing.revision });
      setDataset((current) => {
        if (!current) return current;
        if (result.record.status === 'APPROVED') return { ...current, rowCount: Math.max(0, current.rowCount - 1), records: current.records.filter((record) => record.tripRoutingId !== result.record.tripRoutingId), fetchedAt: new Date().toISOString() };
        return { ...current, records: current.records.map((record) => record.tripRoutingId === result.record.tripRoutingId ? { ...record, ...result.record } : record), fetchedAt: new Date().toISOString() };
      });
      setNotice(result.record.status === 'APPROVED' ? 'Trip Routing #' + result.record.tripRoutingId + ' was approved and moved to Shipment Order.' : 'Trip Routing #' + result.record.tripRoutingId + ' was updated in Oracle.');
      setEditing(undefined); setEditForm(undefined);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Trip Routing record could not be updated.'); }
    finally { setSaving(false); }
  }

  async function generateRecords() {
    setSaving(true); setError(''); setNotice('');
    try {
      const result = await api.generateRouteSelected();
      setDataset((current) => current ? { ...current, records: [...result.records, ...current.records], rowCount: current.rowCount + result.count, fetchedAt: new Date().toISOString() } : current);
      setSelectedIds(new Set()); setCurrentPage(1);
      setNotice(String(result.count) + ' random Trip Routing records were created in Oracle.');
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Trip Routing records could not be generated.'); }
    finally { setSaving(false); }
  }

  function toggleRecord(tripRoutingId: number, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(tripRoutingId); else next.delete(tripRoutingId);
      return next;
    });
  }

  function toggleVisibleRecords(records: TripRoutingRecord[], checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      records.forEach((record) => { if (checked) next.add(record.tripRoutingId); else next.delete(record.tripRoutingId); });
      return next;
    });
  }

  function beginBulkEdit() {
    if (!selectedIds.size) return;
    setEditing(undefined); setEditForm(undefined); setBulkEditForm(emptyRouteSelectedBulkEdit()); setError(''); setNotice('');
  }

  async function saveBulkEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!bulkEditForm || !selectedIds.size) return;
    const changes: TripRoutingBulkChanges = {};
    if (bulkEditForm.source.trim()) changes.source = bulkEditForm.source.trim();
    if (bulkEditForm.destination.trim()) changes.destination = bulkEditForm.destination.trim();
    if (bulkEditForm.routeCustomerId) changes.routeCustomerId = Number(bulkEditForm.routeCustomerId);
    if (bulkEditForm.routeDriverId) changes.routeDriverId = Number(bulkEditForm.routeDriverId);
    if (bulkEditForm.equipmentId) changes.equipmentId = Number(bulkEditForm.equipmentId);
    if (bulkEditForm.equipmentQuantity) changes.equipmentQuantity = Number(bulkEditForm.equipmentQuantity);
    if (bulkEditForm.equipmentTimeSensitive) changes.equipmentTimeSensitive = bulkEditForm.equipmentTimeSensitive;
    if (bulkEditForm.shipmentAt) {
      try { changes.shipmentAt = shipmentTimeForSave(bulkEditForm.shipmentAt); }
      catch (error) { setError(error instanceof Error ? error.message : 'Invalid shipment time.'); return; }
    }
    if (bulkEditForm.status) changes.status = bulkEditForm.status;
    if (!Object.keys(changes).length) { setError('Choose at least one value to apply to the selected records.'); return; }
    setSaving(true); setError('');
    try {
      const result = await api.bulkUpdateRouteSelected([...selectedIds], changes, selectedRouteRevisions(dataset, selectedIds));
      const recordsById = new Map(result.records.map((record) => [record.tripRoutingId, record]));
      const approvedIds = new Set(result.records.filter((record) => record.status === 'APPROVED').map((record) => record.tripRoutingId));
      setDataset((current) => current ? { ...current, rowCount: Math.max(0, current.rowCount - approvedIds.size), records: current.records.flatMap((record) => {
        const updated = recordsById.get(record.tripRoutingId);
        if (approvedIds.has(record.tripRoutingId)) return [];
        return updated ? [{ ...record, ...updated }] : [record];
      }), fetchedAt: new Date().toISOString() } : current);
      setSelectedIds(new Set()); setBulkEditForm(undefined);
      setNotice(approvedIds.size ? String(result.updatedCount) + ' Trip Routing records were updated; ' + approvedIds.size + ' approved record' + (approvedIds.size === 1 ? '' : 's') + ' moved to Shipment Order.' : String(result.updatedCount) + ' Trip Routing records were updated in Oracle.');
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Selected Trip Routing records could not be updated.'); }
    finally { setSaving(false); }
  }

  async function deleteSelectedRecords() {
    const ids = [...selectedIds];
    if (!ids.length || !window.confirm('Delete ' + ids.length + ' selected Trip Routing record' + (ids.length === 1 ? '' : 's') + '?')) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const result = await api.deleteRouteSelected(ids, selectedRouteRevisions(dataset, selectedIds));
      const deleted = new Set(result.tripRoutingIds);
      setDataset((current) => current ? { ...current, rowCount: Math.max(0, current.rowCount - result.deletedCount), records: current.records.filter((record) => !deleted.has(record.tripRoutingId)), fetchedAt: new Date().toISOString() } : current);
      setSelectedIds(new Set()); setBulkEditForm(undefined);
      if (editing && deleted.has(editing.tripRoutingId)) { setEditing(undefined); setEditForm(undefined); }
      if (viewingTripSummary && deleted.has(viewingTripSummary.tripRoutingId)) setViewingTripSummary(undefined);
      setNotice(String(result.deletedCount) + ' Trip Routing record' + (result.deletedCount === 1 ? '' : 's') + ' deleted from Oracle.');
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Selected Trip Routing records could not be deleted.'); }
    finally { setSaving(false); }
  }

  const searchText = searchTerm.trim().toLowerCase();
  const filteredRecords = (dataset?.records ?? []).filter((record) => !searchText || [record.tripRoutingId, record.tripId, record.source, record.destination, record.customerName, record.driverName, record.equipmentName, record.selectedRoute, record.status].some((value) => String(value ?? '').toLowerCase().includes(searchText)));
  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / DATA_PAGE_SIZE));
  const selectedPage = Math.min(currentPage, totalPages);
  const firstRecord = (selectedPage - 1) * DATA_PAGE_SIZE;
  const visibleRecords = filteredRecords.slice(firstRecord, firstRecord + DATA_PAGE_SIZE);
  const selectedCount = selectedIds.size;
  const allVisibleSelected = visibleRecords.length > 0 && visibleRecords.every((record) => selectedIds.has(record.tripRoutingId));

  return <section className="crm-page shipping-page route-selected-page">
    <header className="page-header crm-page-header">
        <div><span className="eyebrow">SHIPPING · TRIP ROUTING</span><h1>Route Selected</h1><p>Generate, maintain, and bulk-manage unapproved Oracle trip-routing records.</p></div>
      <button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)} disabled={saving}>↻ &nbsp; Refresh data</button>
    </header>
    <div className="crm-source-bar shipping-source-bar"><span><b>Oracle Autonomous AI Database</b> · {dataset?.source ?? 'FLEETFLOWUSER.FF_TRIP_ROUTING'}</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>
    {notice && <div className="route-page-notice" role="status"><b>✓</b> {notice}</div>}
    {error && dataset && <div className="crm-state error" role="alert"><b>Route Selected action could not be completed</b><p>{error}</p></div>}
    <section className="panel crm-data-panel">
      <div className="section-title">
        <div><h2>Unapproved Trip Routing records {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>Generated records use Oracle reference data and begin in NEW status. Approved records appear in Shipment Order.</p></div>
        <div className="route-selected-page-actions">
          <button className="operating-location-add-button" type="button" onClick={() => void generateRecords()} disabled={saving}>+ Generate 10 random records</button>
        </div>
      </div>
      {loading ? <div className="crm-state" role="status">Loading Oracle Trip Routing records…</div> : error && !dataset ? <div className="crm-state error" role="alert"><b>Unable to load Route Selected data</b><p>{error}</p></div> : <>
        <div className="crm-table-toolbar route-selected-toolbar">
          <label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} onChange={(event) => { setSearchTerm(event.target.value); setCurrentPage(1); }} placeholder="Search trip routing records" aria-label="Search trip routing records" /></label>
          <div className="route-selection-actions">
            <span>{selectedCount ? String(selectedCount) + ' selected' : 'Select records for bulk actions'}</span>
            <button type="button" onClick={beginBulkEdit} disabled={!selectedCount || saving}>Edit selected</button>
            <button className="danger" type="button" onClick={() => void deleteSelectedRecords()} disabled={!selectedCount || saving}>Delete selected</button>
          </div>
          <span className="crm-result-summary">{filteredRecords.length ? 'Showing ' + (firstRecord + 1) + '–' + Math.min(firstRecord + DATA_PAGE_SIZE, filteredRecords.length) + ' of ' + filteredRecords.length : 'No matching records'} · 10 per page</span>
        </div>
        <div className="table-wrap crm-table-wrap">
          <table className="crm-table route-selected-table">
            <thead><tr>
              <th className="route-select-column"><input type="checkbox" checked={allVisibleSelected} onChange={(event) => toggleVisibleRecords(visibleRecords, event.target.checked)} aria-label="Select all visible Trip Routing records" disabled={!visibleRecords.length || saving} /></th>
              <th>Routing ID</th><th>Trip</th><th>Source → Destination</th><th>Customer</th><th>Driver</th><th>Equipment</th><th>Qty</th><th>Shipment</th><th>Route</th><th>Status</th><th>Actions</th>
            </tr></thead>
            <tbody>{visibleRecords.map((record) => <tr key={record.tripRoutingId} className={selectedIds.has(record.tripRoutingId) ? 'selected' : undefined}>
              <td className="route-select-cell"><input type="checkbox" checked={selectedIds.has(record.tripRoutingId)} onChange={(event) => toggleRecord(record.tripRoutingId, event.target.checked)} aria-label={'Select Trip Routing #' + record.tripRoutingId} disabled={saving} /></td>
              <td>#{record.tripRoutingId}</td><td>{record.tripId}</td><td>{record.source} <span className="arrow">→</span> {record.destination}</td><td>{record.customerName}</td><td>{record.driverName}</td><td>{record.equipmentName}{record.equipmentTimeSensitive === 'Y' && <small className="time-sensitive">Time-sensitive</small>}</td><td>{record.equipmentQuantity}</td><td>{new Date(record.shipmentAt).toLocaleString()}</td><td>{record.selectedRoute ?? '—'}</td><td><span className={'route-status ' + record.status.toLowerCase()}>{record.status}</span></td><td className="fleet-record-actions"><button type="button" onClick={() => setViewingTripSummary(record)} disabled={!record.tripSummaryMarkdown} title={record.tripSummaryMarkdown ? 'View trip details Markdown' : 'No AI Agent Review summary has been saved for this trip'}>View details</button><button type="button" onClick={() => beginEdit(record)} disabled={saving}>Edit</button></td>
            </tr>)}</tbody>
          </table>
          {!filteredRecords.length && <div className="crm-state">No Trip Routing records match “{searchTerm}”.</div>}
        </div>
        <nav className="crm-pagination" aria-label="Trip Routing pagination"><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => setCurrentPage(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => setCurrentPage(selectedPage + 1)} disabled={selectedPage === totalPages}>Next ›</button></div></nav>
      </>}
    </section>
    {editing && editForm && referenceOptions && <section className="panel route-edit-panel">
      <div className="section-title"><div><span className="eyebrow">EDIT TRIP ROUTING #{editing.tripRoutingId}</span><h2>{editing.tripId}</h2></div><button type="button" className="review-button" onClick={() => { setEditing(undefined); setEditForm(undefined); }} disabled={saving}>Cancel</button></div>
      <form className="route-edit-form" onSubmit={saveEdit}>
        <label><span>Source</span><input required value={editForm.source} onChange={(event) => setEditForm({ ...editForm, source: event.target.value })} /></label>
        <label><span>Destination</span><input required value={editForm.destination} onChange={(event) => setEditForm({ ...editForm, destination: event.target.value })} /></label>
        <label><span>Customer</span><select value={editForm.routeCustomerId} onChange={(event) => setEditForm({ ...editForm, routeCustomerId: Number(event.target.value) })}>{referenceOptions.customers.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        <label><span>Driver</span><select value={editForm.routeDriverId} onChange={(event) => setEditForm({ ...editForm, routeDriverId: Number(event.target.value) })}>{referenceOptions.drivers.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        <label><span>Equipment</span><select value={editForm.equipmentId} onChange={(event) => setEditForm({ ...editForm, equipmentId: Number(event.target.value) })}>{referenceOptions.equipments.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        <label><span>Time sensitivity</span><select value={editForm.equipmentTimeSensitive} onChange={(event) => setEditForm({ ...editForm, equipmentTimeSensitive: event.target.value as RouteSelectedEdit['equipmentTimeSensitive'] })}><option value="Y">Y</option><option value="N">N</option></select></label>
        <label><span>Quantity</span><input type="number" min="1" max="10" required value={editForm.equipmentQuantity} onChange={(event) => setEditForm({ ...editForm, equipmentQuantity: Number(event.target.value) })} /></label>
        <label><span>Shipment date and time (local)</span><input type="datetime-local" required value={editForm.shipmentAt} onChange={(event) => setEditForm({ ...editForm, shipmentAt: event.target.value })} /></label>
        <label><span>Status</span><select value={editForm.status} onChange={(event) => setEditForm({ ...editForm, status: event.target.value as RouteSelectedEdit['status'] })}><option value="NEW">New</option><option value="RECOMMENDED">Recommended</option><option value="APPROVED">Approved</option></select></label>
        <button className="approve-action" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save trip details'}</button>
      </form>
    </section>}
    {bulkEditForm && referenceOptions && <section className="panel route-edit-panel route-bulk-edit-panel">
      <div className="section-title"><div><span className="eyebrow">BULK EDIT</span><h2>{selectedCount} selected Trip Routing records</h2><p>Leave a field blank to keep its existing value on every selected record.</p></div><button type="button" className="review-button" onClick={() => setBulkEditForm(undefined)} disabled={saving}>Cancel</button></div>
      <form className="route-edit-form" onSubmit={saveBulkEdit}>
        <label><span>Source</span><input value={bulkEditForm.source} placeholder="Keep existing" onChange={(event) => setBulkEditForm({ ...bulkEditForm, source: event.target.value })} /></label>
        <label><span>Destination</span><input value={bulkEditForm.destination} placeholder="Keep existing" onChange={(event) => setBulkEditForm({ ...bulkEditForm, destination: event.target.value })} /></label>
        <label><span>Customer</span><select value={bulkEditForm.routeCustomerId} onChange={(event) => setBulkEditForm({ ...bulkEditForm, routeCustomerId: event.target.value })}><option value="">Keep existing</option>{referenceOptions.customers.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        <label><span>Driver</span><select value={bulkEditForm.routeDriverId} onChange={(event) => setBulkEditForm({ ...bulkEditForm, routeDriverId: event.target.value })}><option value="">Keep existing</option>{referenceOptions.drivers.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        <label><span>Equipment</span><select value={bulkEditForm.equipmentId} onChange={(event) => setBulkEditForm({ ...bulkEditForm, equipmentId: event.target.value })}><option value="">Keep existing</option>{referenceOptions.equipments.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        <label><span>Time sensitivity</span><select value={bulkEditForm.equipmentTimeSensitive} onChange={(event) => setBulkEditForm({ ...bulkEditForm, equipmentTimeSensitive: event.target.value as RouteSelectedBulkEdit['equipmentTimeSensitive'] })}><option value="">Keep existing</option><option value="Y">Y</option><option value="N">N</option></select></label>
        <label><span>Quantity</span><input type="number" min="1" max="10" value={bulkEditForm.equipmentQuantity} placeholder="Keep existing" onChange={(event) => setBulkEditForm({ ...bulkEditForm, equipmentQuantity: event.target.value })} /></label>
        <label><span>Shipment date and time (local)</span><input type="datetime-local" value={bulkEditForm.shipmentAt} onChange={(event) => setBulkEditForm({ ...bulkEditForm, shipmentAt: event.target.value })} /></label>
        <label><span>Status</span><select value={bulkEditForm.status} onChange={(event) => setBulkEditForm({ ...bulkEditForm, status: event.target.value as RouteSelectedBulkEdit['status'] })}><option value="">Keep existing</option><option value="NEW">New</option><option value="RECOMMENDED">Recommended</option><option value="APPROVED">Approved</option></select></label>
        <button className="approve-action" type="submit" disabled={saving || !selectedCount}>{saving ? 'Saving…' : 'Apply to ' + selectedCount + ' record' + (selectedCount === 1 ? '' : 's')}</button>
      </form>
    </section>}
    {viewingTripSummary?.tripSummaryMarkdown && <TripSummaryMarkdownDialog record={viewingTripSummary} onClose={() => setViewingTripSummary(undefined)} />}
  </section>;
}

function TripSummaryMarkdownDialog({ onClose, record }: { onClose: () => void; record: TripRoutingRecord }) {
  const [reportMarkdown, setReportMarkdown] = useState('');
  const [reportProvider, setReportProvider] = useState('');
  const [formatting, setFormatting] = useState(true);
  const [formatError, setFormatError] = useState('');
  const [servedFromCache, setServedFromCache] = useState(false);

  useEffect(() => {
    let current = true;
    setFormatting(true); setFormatError(''); setReportMarkdown(''); setReportProvider(''); setServedFromCache(false);
    void api.formatTripSummary(record.tripRoutingId).then((response) => {
      if (!current) return;
      setReportMarkdown(response.reportMarkdown);
      setReportProvider(response.provider + ' · ' + response.model);
      setServedFromCache(response.cached);
    }).catch((error: unknown) => {
      if (current) setFormatError(error instanceof Error ? error.message : 'The saved AI Agent Review approval summary could not be loaded.');
    }).finally(() => { if (current) setFormatting(false); });
    return () => { current = false; };
  }, [record.tripRoutingId]);

  const displayedMarkdown = reportMarkdown || record.tripSummaryMarkdown || '';
  return <ModalDialog labelledBy="trip-summary-title" className="" onClose={onClose}>
    <section className="workbench trip-summary-markdown-dialog">
      <header className="workbench-header"><div><span className="eyebrow">TRIP DETAILS · AI AGENT REVIEW</span><h2 id="trip-summary-title">{record.tripId}</h2><p>Trip Routing #{record.tripRoutingId} · {record.source} → {record.destination}</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close trip details">×</button></header>
      {formatting && <div className="trip-summary-format-status" role="status">✦ Checking the saved trip approval report…</div>}
      {formatError && <div className="trip-summary-format-status error" role="alert">The saved AI Agent Review approval summary could not be loaded. Showing the stored Markdown.</div>}
      {!formatting && !formatError && reportMarkdown && <div className="trip-summary-format-status" role="status">{servedFromCache ? '✓ Showing the saved AI Agent Review approval summary.' : '✓ AI Agent Review approval summary saved for this trip.'}</div>}
      <div className="trip-summary-markdown-content markdown-answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{displayedMarkdown}</ReactMarkdown></div>
      {reportProvider && <small className="trip-summary-format-provider">Formatted for presentation by {reportProvider}</small>}
      <footer className="workbench-actions"><button className="reject-action" type="button" onClick={onClose}>Close</button><button className="outline-button" type="button" disabled={formatting || !reportMarkdown} onClick={() => downloadMarkdownFile(reportMarkdown, record.tripId)}>Download Markdown</button></footer>
    </section>
  </ModalDialog>;
}

function OperatingLocationsPage() {
  const [dataset, setDataset] = useState<OperatingLocationsDataset>();
  const [editing, setEditing] = useState<OperatingLocationRecord | 'new'>();
  const [form, setForm] = useState<OperatingLocationInput>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [requestId, setRequestId] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    let current = true;
    setLoading(true); setError(''); setNotice(''); setSearchTerm(''); setCurrentPage(1); setEditing(undefined); setForm(undefined);
    void api.operatingLocations().then((response) => { if (current) setDataset(response); }).catch((requestError: unknown) => {
      if (current) setError(requestError instanceof Error ? requestError.message : 'Operating locations could not be loaded.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [requestId]);

  function beginCreate() {
    setEditing('new'); setForm({ originRegion: 'Dallas, TX', destinationRegion: 'Chicago, IL' }); setError(''); setNotice('');
  }

  function beginEdit(record: OperatingLocationRecord) {
    setEditing(record); setForm({ originRegion: record.originRegion, destinationRegion: record.destinationRegion }); setError(''); setNotice('');
  }

  async function saveLocation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !form) return;
    setSaving(true); setError('');
    try {
      const creating = editing === 'new';
      const result = creating ? await api.createOperatingLocation(form) : await api.updateOperatingLocation(editing.routeId, form);
      setDataset((current) => current ? creating
        ? { ...current, rowCount: current.rowCount + 1, records: [result.record, ...current.records] }
        : { ...current, records: current.records.map((record) => record.routeId === result.record.routeId ? result.record : record) }
        : current);
      setNotice(`Operating location #${result.record.routeId} was ${creating ? 'created' : 'updated'} in Oracle.`);
      setEditing(undefined); setForm(undefined);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Operating location could not be saved.'); }
    finally { setSaving(false); }
  }

  async function removeLocation(record: OperatingLocationRecord) {
    if (!window.confirm(`Delete operating location #${record.routeId}: ${record.originRegion} → ${record.destinationRegion}?`)) return;
    setSaving(true); setError('');
    try {
      await api.deleteOperatingLocation(record.routeId);
      setDataset((current) => current ? { ...current, rowCount: Math.max(0, current.rowCount - 1), records: current.records.filter((item) => item.routeId !== record.routeId) } : current);
      if (editing !== 'new' && editing?.routeId === record.routeId) { setEditing(undefined); setForm(undefined); }
      setNotice(`Operating location #${record.routeId} was deleted from Oracle.`);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Operating location could not be deleted.'); }
    finally { setSaving(false); }
  }

  const searchText = searchTerm.trim().toLowerCase();
  const filteredRecords = (dataset?.records ?? []).filter((record) => !searchText || [record.routeId, record.originRegion, record.destinationRegion].some((value) => String(value).toLowerCase().includes(searchText)));
  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / DATA_PAGE_SIZE));
  const selectedPage = Math.min(currentPage, totalPages);
  const firstRecord = (selectedPage - 1) * DATA_PAGE_SIZE;
  const visibleRecords = filteredRecords.slice(firstRecord, firstRecord + DATA_PAGE_SIZE);

  return <section className="crm-page shipping-page operating-locations-page"><header className="page-header crm-page-header"><div><span className="eyebrow">SHIPPING</span><h1>Operating locations</h1><p>Maintain the Oracle-backed origin and destination regions used for shipping operations.</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)}>↻ &nbsp; Refresh data</button></header><div className="crm-source-bar shipping-source-bar"><span><b>Oracle Autonomous AI Database</b> · {dataset?.source ?? 'FLEETFLOWUSER.FF_SHIPPING_LOCATIONS'}</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>{notice && <div className="route-page-notice" role="status"><b>✓</b> {notice}</div>}{error && dataset && <div className="crm-state error" role="alert"><b>Unable to update operating location</b><p>{error}</p></div>}<section className="panel crm-data-panel"><div className="section-title"><div><h2>Operating locations {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>Add, edit, or delete Oracle shipping lanes. Route IDs are generated automatically.</p></div><button className="operating-location-add-button" type="button" onClick={beginCreate}>+ Add record</button></div>{loading ? <div className="crm-state" role="status">Loading Oracle operating locations…</div> : error && !dataset ? <div className="crm-state error" role="alert"><b>Unable to load Operating locations</b><p>{error}</p></div> : <><div className="crm-table-toolbar"><label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} onChange={(event) => { setSearchTerm(event.target.value); setCurrentPage(1); }} placeholder="Search route ID, origin, or destination" aria-label="Search Operating locations" /></label><span className="crm-result-summary">{filteredRecords.length ? `Showing ${firstRecord + 1}–${Math.min(firstRecord + DATA_PAGE_SIZE, filteredRecords.length)} of ${filteredRecords.length}` : 'No matching records'} · 10 per page</span></div><div className="table-wrap crm-table-wrap"><table className="crm-table operating-locations-table"><thead><tr><th>Route ID</th><th>Origin region</th><th>Destination region</th><th>Last updated</th><th>Actions</th></tr></thead><tbody>{visibleRecords.map((record) => <tr key={record.routeId}><td>#{record.routeId}</td><td>{record.originRegion}</td><td>{record.destinationRegion}</td><td>{new Date(record.updatedAt).toLocaleString()}</td><td className="fleet-record-actions"><button type="button" onClick={() => beginEdit(record)} disabled={saving}>Edit</button><button className="danger" type="button" onClick={() => void removeLocation(record)} disabled={saving}>Delete</button></td></tr>)}</tbody></table>{!filteredRecords.length && <div className="crm-state">No operating locations are configured. Add Dallas, TX → Chicago, IL to create the first one.</div>}</div><nav className="crm-pagination" aria-label="Operating locations pagination"><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => setCurrentPage(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => setCurrentPage(selectedPage + 1)} disabled={selectedPage === totalPages}>Next ›</button></div></nav></>}</section>{editing && form && <section className="panel route-edit-panel operating-location-edit-panel"><div className="section-title"><div><span className="eyebrow">{editing === 'new' ? 'ADD OPERATING LOCATION' : `EDIT OPERATING LOCATION #${editing.routeId}`}</span><h2>{editing === 'new' ? 'New shipping lane' : `${editing.originRegion} → ${editing.destinationRegion}`}</h2><p>Route ID is generated by Oracle when a new location is saved.</p></div><button type="button" className="review-button" onClick={() => { setEditing(undefined); setForm(undefined); }} disabled={saving}>Cancel</button></div><form className="route-edit-form operating-location-edit-form" onSubmit={saveLocation}><label><span>Origin region</span><input required value={form.originRegion} onChange={(event) => setForm({ ...form, originRegion: event.target.value })} placeholder="Dallas, TX" /></label><label><span>Destination region</span><input required value={form.destinationRegion} onChange={(event) => setForm({ ...form, destinationRegion: event.target.value })} placeholder="Chicago, IL" /></label><button className="approve-action" type="submit" disabled={saving}>{saving ? 'Saving…' : editing === 'new' ? 'Create operating location' : 'Save location changes'}</button></form></section>}</section>;
}

function OmsDataPage({ page }: { page: OmsPage }) {
  const profile = OMS_PAGE_PROFILES[page];
  const [requestId, setRequestId] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');

  const { dataset, loading, error, page: selectedPage, setPage: setCurrentPage } = useCatalogPage(profile.path, searchTerm, requestId);
  const totalCount = dataset?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / DATA_PAGE_SIZE));
  const firstRecord = (selectedPage - 1) * DATA_PAGE_SIZE;
  const visibleRecords = dataset?.records ?? [];

  return <section className="crm-page oms-page">
    <header className="page-header crm-page-header"><div><span className="eyebrow">OMS</span><h1>{profile.title}</h1><p>{profile.description}</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)}>↻ &nbsp; Refresh data</button></header>
    <div className="crm-source-bar oms-source-bar"><span><b>Azure SQL</b> · {dataset?.source ?? 'logi OMS'}</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>
    <section className="panel crm-data-panel">
      <div className="section-title"><div><h2>{profile.title} {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>OMS records are loaded from Azure SQL by page.</p></div></div>
      <div className="crm-table-toolbar"><label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} maxLength={160} onChange={(event) => { setSearchTerm(event.target.value); setCurrentPage(1); }} placeholder={`Search ${profile.title.toLowerCase()}`} aria-label={`Search ${profile.title}`} /></label><span className="crm-result-summary">{loading ? 'Loading records…' : totalCount ? `Showing ${firstRecord + 1}–${Math.min(firstRecord + DATA_PAGE_SIZE, totalCount)} of ${totalCount}` : 'No matching records'} · 10 per page</span></div>{loading ? <div className="crm-state" role="status">Loading Azure SQL OMS records…</div> : error ? <div className="crm-state error" role="alert"><b>Unable to load OMS data</b><p>{error}</p></div> : <><div className="table-wrap crm-table-wrap"><table className="crm-table"><thead><tr>{profile.columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead><tbody>{visibleRecords.map((record, index) => <tr key={String(record[profile.columns[0].key] ?? firstRecord + index)}>{profile.columns.map((column) => <td key={column.key}>{formatCrmValue(record[column.key])}</td>)}</tr>)}</tbody></table>{dataset?.rowCount === 0 ? <div className="crm-state">No records were returned from Azure SQL OMS.</div> : totalCount === 0 && <div className="crm-state">No records match “{searchTerm}”.</div>}</div><nav className="crm-pagination" aria-label={`${profile.title} pagination`}><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => setCurrentPage(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => setCurrentPage(selectedPage + 1)} disabled={!dataset?.nextCursor}>Next ›</button></div></nav></>}
    </section>
  </section>;
}

type RiskFeatureEditForm = Omit<RiskFeatureUpdate, 'value' | 'confidence'> & { value: string; confidence: string };

function riskFeatureDateInput(value: unknown) {
  return String(value ?? '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? '';
}

function riskFeatureJsonInput(value: unknown) {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value ?? {}); } catch { return ''; }
}

function KpiDataPage({ page }: { page: KpiPage }) {
  const isCostKpi = page === 'cost-kpi';
  const isRiskFeatures = !isCostKpi;
  const [editingRiskFeature, setEditingRiskFeature] = useState<Record<string, unknown>>();
  const [riskFeatureForm, setRiskFeatureForm] = useState<RiskFeatureEditForm>();
  const [selectedRiskFeatureIds, setSelectedRiskFeatureIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [requestId, setRequestId] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const title = isCostKpi ? 'Cost KPI' : 'Risk Features';
  const description = isCostKpi ? 'Historical cost and KPI evidence through the Oracle DBX_ICEBERG_CATALOG_JC database link.' : 'ETA risk-model features through the Oracle DBX_ICEBERG_CATALOG_JC database link.';
  const columns = isCostKpi
    ? [{ key: 'fact_id', label: 'Fact ID' }, { key: 'trip_or_lane_id', label: 'Trip / Lane' }, { key: 'metric_code', label: 'Metric' }, { key: 'cost_component', label: 'Cost Component' }, { key: 'value', label: 'Value' }, { key: 'currency_code', label: 'Currency' }, { key: 'unit', label: 'Unit' }, { key: 'confidence', label: 'Confidence' }, { key: 'period_end', label: 'Period End' }, { key: 'quality_status', label: 'Quality' }]
    : [{ key: 'feature_id', label: 'Feature ID' }, { key: 'trip_or_lane_id', label: 'Trip / Lane' }, { key: 'feature_code', label: 'Feature' }, { key: 'risk_level', label: 'Risk Level' }, { key: 'value', label: 'Value' }, { key: 'unit', label: 'Unit' }, { key: 'confidence', label: 'Confidence' }, { key: 'model_version', label: 'Model Version' }, { key: 'period_end', label: 'Period End' }, { key: 'quality_status', label: 'Quality' }];

  const { dataset, loading, error: loadError, page: selectedPage, setPage: setCurrentPage } = useCatalogPage(isCostKpi ? '/kpis/cost-kpi' : '/kpis/risk-features', searchTerm, requestId);
  const totalCount = dataset?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / DATA_PAGE_SIZE));
  const firstRecord = (selectedPage - 1) * DATA_PAGE_SIZE;
  const visibleRecords = dataset?.records ?? [];
  useEffect(() => { setEditingRiskFeature(undefined); setRiskFeatureForm(undefined); setSelectedRiskFeatureIds(new Set()); setError(''); setNotice(''); }, [page]);
  const selectedRiskFeatureCount = selectedRiskFeatureIds.size;
  const allVisibleRiskFeaturesSelected = isRiskFeatures && visibleRecords.length > 0 && visibleRecords.every((record) => selectedRiskFeatureIds.has(String(record.feature_id ?? '')));

  function toggleRiskFeature(featureId: string, checked: boolean) {
    if (!featureId) return;
    setSelectedRiskFeatureIds((current) => {
      const next = new Set(current);
      if (checked) next.add(featureId); else next.delete(featureId);
      return next;
    });
  }

  function toggleVisibleRiskFeatures(records: Record<string, unknown>[], checked: boolean) {
    setSelectedRiskFeatureIds((current) => {
      const next = new Set(current);
      records.forEach((record) => {
        const featureId = String(record.feature_id ?? '');
        if (!featureId) return;
        if (checked) next.add(featureId); else next.delete(featureId);
      });
      return next;
    });
  }

  function beginRiskFeatureEdit(record: Record<string, unknown>) {
    const riskLevel = String(record.risk_level ?? 'LOW').toUpperCase();
    const freshnessStatus = String(record.freshness_status ?? 'FRESH').toUpperCase();
    const qualityStatus = String(record.quality_status ?? 'VALID').toUpperCase();
    setError(''); setNotice(''); setEditingRiskFeature(record);
    setRiskFeatureForm({
      tripOrLaneId: String(record.trip_or_lane_id ?? ''),
      periodStart: riskFeatureDateInput(record.period_start),
      periodEnd: riskFeatureDateInput(record.period_end),
      featureCode: String(record.feature_code ?? ''),
      featureDefinition: String(record.feature_definition ?? ''),
      value: String(record.value ?? ''),
      unit: String(record.unit ?? ''),
      confidence: String(record.confidence ?? ''),
      modelVersion: String(record.model_version ?? ''),
      riskLevel: riskLevel === 'MEDIUM' || riskLevel === 'HIGH' ? riskLevel : 'LOW',
      freshnessStatus: freshnessStatus === 'STALE' || freshnessStatus === 'UNAVAILABLE' ? freshnessStatus : 'FRESH',
      qualityStatus: qualityStatus === 'INVALID' || qualityStatus === 'PARTIAL' ? qualityStatus : 'VALID',
      lineageJson: riskFeatureJsonInput(record.lineage_json),
    });
  }

  async function saveRiskFeature(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const featureId = String(editingRiskFeature?.feature_id ?? '');
    if (!featureId || !riskFeatureForm) return;
    setSaving(true); setError(''); setNotice('');
    try {
      await api.updateRiskFeature(featureId, { ...riskFeatureForm, value: Number(riskFeatureForm.value), confidence: Number(riskFeatureForm.confidence) });
      setRequestId(value => value + 1);
      setEditingRiskFeature(undefined); setRiskFeatureForm(undefined); setNotice(`Risk Feature ${featureId} was saved through the Oracle database link.`);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Risk Feature could not be saved through the Oracle database link.');
    } finally { setSaving(false); }
  }

  async function deleteSelectedRiskFeatures() {
    const featureIds = [...selectedRiskFeatureIds];
    if (!featureIds.length || !window.confirm(`Delete ${featureIds.length} selected Risk Feature record${featureIds.length === 1 ? '' : 's'} through the Oracle database link? This cannot be undone.`)) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const result = await api.deleteRiskFeatures(featureIds);
      setRequestId(value => value + 1);
      setSelectedRiskFeatureIds(new Set());
      if (editingRiskFeature && result.featureIds.includes(String(editingRiskFeature.feature_id ?? ''))) { setEditingRiskFeature(undefined); setRiskFeatureForm(undefined); }
      setNotice(`${result.deletedCount} Risk Feature record${result.deletedCount === 1 ? '' : 's'} deleted through the Oracle database link.`);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : 'Selected Risk Feature records could not be deleted through the Oracle database link.');
    } finally { setSaving(false); }
  }

  return <section className="crm-page kpi-page">
    <header className="page-header crm-page-header"><div><span className="eyebrow">Analytics</span><h1>{title}</h1><p>{description}</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)} disabled={saving}>↻ &nbsp; Refresh data</button></header>
    <div className="crm-source-bar kpi-source-bar"><span><b>Oracle</b> · {dataset?.source ?? 'DBX_ICEBERG_CATALOG_JC database link'}</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>
    {notice && <div className="route-page-notice" role="status"><b>✓</b> {notice}</div>}
    {!loading && dataset?.analytics && <ExecutiveAnalytics page={page} analytics={dataset.analytics} />}
    <section className="panel crm-data-panel">
      <div className="section-title"><div><h2>{title} records {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>{isRiskFeatures ? 'Edit or delete selected risk-feature evidence through the Oracle database link. Feature ID and tenant scope remain immutable.' : 'Read-only Iceberg analytics data retrieved through the local FleetFlow API.'}</p></div></div>
      <div className="crm-table-toolbar risk-feature-toolbar"><label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} maxLength={160} onChange={(event) => { setSearchTerm(event.target.value); setCurrentPage(1); }} placeholder={`Search ${title.toLowerCase()} records`} aria-label={`Search ${title} records`} /></label>{isRiskFeatures && <div className="route-selection-actions"><span>{selectedRiskFeatureCount ? `${selectedRiskFeatureCount} selected` : 'Select records to delete'}</span><button className="danger" type="button" onClick={() => void deleteSelectedRiskFeatures()} disabled={!selectedRiskFeatureCount || saving || loading}>Delete selected</button></div>}<span className="crm-result-summary">{loading ? 'Loading records…' : totalCount ? `Showing ${firstRecord + 1}–${Math.min(firstRecord + DATA_PAGE_SIZE, totalCount)} of ${totalCount}` : 'No matching records'} · 10 per page</span></div>{loading ? <div className="crm-state" role="status">Loading Oracle DB link analytics records…</div> : loadError ? <div className="crm-state error" role="alert"><b>Unable to load KPI data</b><p>{loadError}</p></div> : <>{error && <div className="crm-state error" role="alert"><b>Unable to save or delete Risk Feature</b><p>{error}</p></div>}<div className="table-wrap crm-table-wrap"><table className={`crm-table${isRiskFeatures ? ' risk-feature-table' : ''}`}><thead><tr>{isRiskFeatures && <th className="route-select-column"><input type="checkbox" checked={allVisibleRiskFeaturesSelected} onChange={(event) => toggleVisibleRiskFeatures(visibleRecords, event.target.checked)} aria-label="Select all visible Risk Feature records" disabled={!visibleRecords.length || saving} /></th>}{columns.map((column) => <th key={column.key}>{column.label}</th>)}{isRiskFeatures && <th>Actions</th>}</tr></thead><tbody>{visibleRecords.map((record, index) => { const featureId = String(record.feature_id ?? ''); return <tr key={String(record[columns[0].key] ?? firstRecord + index)} className={isRiskFeatures && selectedRiskFeatureIds.has(featureId) ? 'selected' : undefined}>{isRiskFeatures && <td className="route-select-cell"><input type="checkbox" checked={selectedRiskFeatureIds.has(featureId)} onChange={(event) => toggleRiskFeature(featureId, event.target.checked)} aria-label={`Select Risk Feature ${featureId}`} disabled={saving || !featureId} /></td>}{columns.map((column) => <td key={column.key}>{formatCrmValue(record[column.key])}</td>)}{isRiskFeatures && <td className="fleet-record-actions"><button type="button" onClick={() => beginRiskFeatureEdit(record)} disabled={saving}>Edit</button></td>}</tr>; })}</tbody></table>{dataset?.rowCount === 0 ? <div className="crm-state">No records were returned through the Oracle database link.</div> : totalCount === 0 && <div className="crm-state">No records match “{searchTerm}”.</div>}</div><nav className="crm-pagination" aria-label={`${title} pagination`}><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => setCurrentPage(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => setCurrentPage(selectedPage + 1)} disabled={!dataset?.nextCursor}>Next ›</button></div></nav></>}
    </section>
    {isRiskFeatures && editingRiskFeature && riskFeatureForm && <section className="panel route-edit-panel risk-feature-edit-panel"><div className="section-title"><div><span className="eyebrow">EDIT RISK FEATURE</span><h2>{String(editingRiskFeature.feature_id)}</h2><p>Saving updates the matching Iceberg record through the Oracle database link.</p></div><button className="review-button" type="button" onClick={() => { setEditingRiskFeature(undefined); setRiskFeatureForm(undefined); }} disabled={saving}>Cancel</button></div><form className="route-edit-form risk-feature-edit-form" onSubmit={saveRiskFeature}><label><span>Trip / Lane</span><input required maxLength={200} value={riskFeatureForm.tripOrLaneId} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, tripOrLaneId: event.target.value })} /></label><label><span>Feature code</span><input required maxLength={200} value={riskFeatureForm.featureCode} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, featureCode: event.target.value })} /></label><label><span>Period start</span><input required type="date" value={riskFeatureForm.periodStart} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, periodStart: event.target.value })} /></label><label><span>Period end</span><input required type="date" value={riskFeatureForm.periodEnd} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, periodEnd: event.target.value })} /></label><label><span>Value</span><input required type="number" step="0.0001" value={riskFeatureForm.value} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, value: event.target.value })} /></label><label><span>Unit</span><input required maxLength={100} value={riskFeatureForm.unit} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, unit: event.target.value })} /></label><label><span>Confidence</span><input required type="number" min="0" max="1" step="0.0001" value={riskFeatureForm.confidence} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, confidence: event.target.value })} /></label><label><span>Risk level</span><select value={riskFeatureForm.riskLevel} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, riskLevel: event.target.value as RiskFeatureUpdate['riskLevel'] })}><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option></select></label><label><span>Model version</span><input required maxLength={200} value={riskFeatureForm.modelVersion} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, modelVersion: event.target.value })} /></label><label><span>Freshness</span><select value={riskFeatureForm.freshnessStatus} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, freshnessStatus: event.target.value as RiskFeatureUpdate['freshnessStatus'] })}><option value="FRESH">Fresh</option><option value="STALE">Stale</option><option value="UNAVAILABLE">Unavailable</option></select></label><label><span>Quality</span><select value={riskFeatureForm.qualityStatus} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, qualityStatus: event.target.value as RiskFeatureUpdate['qualityStatus'] })}><option value="VALID">Valid</option><option value="PARTIAL">Partial</option><option value="INVALID">Invalid</option></select></label><label><span>Feature definition</span><textarea required maxLength={2000} value={riskFeatureForm.featureDefinition} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, featureDefinition: event.target.value })} /></label><label><span>Lineage JSON</span><textarea required maxLength={10000} value={riskFeatureForm.lineageJson} onChange={(event) => setRiskFeatureForm({ ...riskFeatureForm, lineageJson: event.target.value })} /></label><button className="approve-action" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save through Oracle DB link'}</button></form></section>}
  </section>;
}

function metricNumber(value: unknown) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function formatNumber(value: number, maximumFractionDigits = 2) { return value.toLocaleString(undefined, { maximumFractionDigits }); }

function formatConfidence(value: number) { return `${(value * 100).toFixed(1)}%`; }

function formatCost(value: number, currency?: string) {
  if (currency) {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(value); } catch { /* fall through */ }
  }
  return formatNumber(value);
}

function ExecutiveMetric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="executive-metric"><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</div>;
}

function HorizontalBarChart({ title, detail, items, format, className = '' }: { title: string; detail: string; items: Array<{ label: string; value: number; note: string }>; format: (value: number) => string; className?: string }) {
  const maximum = Math.max(...items.map((item) => Math.abs(item.value)), 1);
  return <section className={`analytics-chart ${className}`} aria-label={title}><div className="analytics-chart-heading"><div><h3>{title}</h3><p>{detail}</p></div></div>{items.length ? <div className="analytics-bars">{items.map((item) => <div className="analytics-bar-row" key={item.label}><div><b title={item.label}>{item.label}</b><small>{item.note}</small></div><div className="analytics-bar-track"><i style={{ width: `${Math.max(4, Math.round(Math.abs(item.value) / maximum * 100))}%` }} /></div><strong>{format(item.value)}</strong></div>)}</div> : <p className="analytics-empty">No chartable values were returned.</p>}</section>;
}

function ExecutiveAnalytics({ page, analytics }: { page: KpiPage; analytics: CatalogAnalytics }) {
  const isCostKpi = page === 'cost-kpi';
  const { groups, secondaryGroups, count, total: totalValue, confidenceTotal, currency, highRiskCount } = analytics;
  const averageValue = count ? totalValue / count : 0;
  const averageConfidence = count ? confidenceTotal / count : 0;
  const chartGroups = [...groups].sort((left, right) => isCostKpi ? right.total - left.total : right.count - left.count).slice(0, 5);
  const featureGroups = [...secondaryGroups].sort((left, right) => isCostKpi ? right.count - left.count : right.total / right.count - left.total / left.count).slice(0, 5);
  const valueFormatter = (value: number) => isCostKpi ? formatCost(value, currency) : formatNumber(value, 2);
  const reportTitle = isCostKpi ? 'Cost component report' : 'Risk level report';
  const reportLabel = isCostKpi ? 'Cost component' : 'Risk level';
  const reportGroups = [...groups].sort((left, right) => isCostKpi ? right.total - left.total : right.count - left.count);

  return <section className="executive-analytics">
    <div className="analytics-section-heading"><div><span className="eyebrow">EXECUTIVE DASHBOARD</span><h2>{isCostKpi ? 'Cost performance' : 'ETA risk posture'}</h2></div><small>{count} Databricks evidence records</small></div>
    <div className="executive-metric-grid">
      {isCostKpi ? <><ExecutiveMetric label="Total cost value" value={formatCost(totalValue, currency)} detail={`Across ${count} reported observations`} /><ExecutiveMetric label="Average observation" value={formatCost(averageValue, currency)} detail="Mean reported cost / KPI value" /><ExecutiveMetric label="Average confidence" value={formatConfidence(averageConfidence)} detail="Source confidence across the dataset" /></> : <><ExecutiveMetric label="Average risk score" value={formatNumber(averageValue, 2)} detail={`Across ${count} risk observations`} /><ExecutiveMetric label="High-risk records" value={formatNumber(highRiskCount, 0)} detail="Records labelled HIGH by the risk feature" /><ExecutiveMetric label="Average confidence" value={formatConfidence(averageConfidence)} detail="Model confidence across the dataset" /></>}
    </div>
    <section className="analytics-charts-section"><div className="analytics-section-heading"><div><span className="eyebrow">CHARTS</span><h2>{isCostKpi ? 'Cost composition and KPI coverage' : 'Risk distribution and feature intensity'}</h2></div></div><div className="analytics-chart-grid"><HorizontalBarChart title={isCostKpi ? 'Cost by component' : 'Records by risk level'} detail={isCostKpi ? 'Total reported value by cost component' : 'Count of model observations by risk band'} items={chartGroups.map((group) => ({ label: group.label, value: isCostKpi ? group.total : group.count, note: `${group.count} records` }))} format={isCostKpi ? valueFormatter : (value) => formatNumber(value, 0)} /><HorizontalBarChart title={isCostKpi ? 'KPI coverage' : 'Average score by feature'} detail={isCostKpi ? 'Record count by cost metric' : 'Mean risk score for the leading features'} items={featureGroups.map((group) => ({ label: group.label, value: isCostKpi ? group.count : group.total / group.count, note: `${group.count} records` }))} format={isCostKpi ? (value) => formatNumber(value, 0) : valueFormatter} /></div></section>
    <section className="analytics-report"><div className="analytics-section-heading"><div><span className="eyebrow">REPORT</span><h2>{reportTitle}</h2></div><small>Aggregated from the loaded Iceberg evidence</small></div><div className="analytics-report-table"><table><thead><tr><th>{reportLabel}</th><th>Records</th><th>{isCostKpi ? 'Total value' : 'Average score'}</th><th>Average confidence</th><th>Latest period</th></tr></thead><tbody>{reportGroups.map((group) => <tr key={group.label}><td>{group.label}</td><td>{formatNumber(group.count, 0)}</td><td>{valueFormatter(isCostKpi ? group.total : group.total / group.count)}</td><td>{formatConfidence(group.confidenceTotal / group.count)}</td><td>{group.latestPeriod || '—'}</td></tr>)}</tbody></table></div></section>
  </section>;
}

type FleetColumn = { label: string; read: (record: Record<string, unknown>) => unknown };
type FleetProfile = { title: string; description: string; metricLabel: string; metricSuffix: string; metric: (record: Record<string, unknown>) => number; categoryLabel: string; category: (record: Record<string, unknown>) => string; columns: FleetColumn[] };

function fleetPayload(record: Record<string, unknown>) { return record.payload && typeof record.payload === 'object' ? record.payload as Record<string, unknown> : {}; }

const fleetProfiles: Record<FleetDatasetPage, FleetProfile> = {
  'vehicle-positions': {
    title: 'Vehicle Positions', description: 'GPS position evidence from MongoDB fleet execution events.', metricLabel: 'Average speed', metricSuffix: 'kph', metric: (record) => metricNumber(fleetPayload(record).speed_kph), categoryLabel: 'GPS quality', category: (record) => String(fleetPayload(record).gps_quality ?? 'Unspecified'),
    columns: [{ label: 'Event ID', read: (record) => record.event_id }, { label: 'Trip', read: (record) => record.trip_id }, { label: 'Vehicle', read: (record) => fleetPayload(record).vehicle_id }, { label: 'Speed', read: (record) => `${formatNumber(metricNumber(fleetPayload(record).speed_kph), 0)} kph` }, { label: 'GPS Quality', read: (record) => fleetPayload(record).gps_quality }, { label: 'Observed At', read: (record) => record.event_at }],
  },
  'driver-statuses': {
    title: 'Driver Statuses', description: 'Driver duty and compliance evidence from MongoDB, using the drivers.csv roster.', metricLabel: 'Average hours remaining', metricSuffix: 'hr', metric: (record) => metricNumber(fleetPayload(record).hours_remaining), categoryLabel: 'Duty status', category: (record) => String(fleetPayload(record).duty_status ?? 'Unspecified'),
    columns: [{ label: 'Event ID', read: (record) => record.event_id }, { label: 'Trip', read: (record) => record.trip_id }, { label: 'Driver', read: (record) => fleetPayload(record).driver_name ?? fleetPayload(record).driver_id }, { label: 'Duty Status', read: (record) => fleetPayload(record).duty_status }, { label: 'Hours Remaining', read: (record) => fleetPayload(record).hours_remaining }, { label: 'Compliance', read: (record) => fleetPayload(record).compliance_status }, { label: 'Observed At', read: (record) => record.event_at }],
  },
  'iot-telemetry': {
    title: 'IoT Telemetry', description: 'Device, temperature, and battery evidence from MongoDB fleet execution events.', metricLabel: 'Average battery', metricSuffix: '%', metric: (record) => metricNumber(fleetPayload(record).battery_percent), categoryLabel: 'Temperature band', category: (record) => metricNumber(fleetPayload(record).temperature_c) <= 8 ? 'Cold chain' : 'Ambient',
    columns: [{ label: 'Event ID', read: (record) => record.event_id }, { label: 'Trip', read: (record) => record.trip_id }, { label: 'Device', read: (record) => fleetPayload(record).device_id }, { label: 'Temperature', read: (record) => `${formatNumber(metricNumber(fleetPayload(record).temperature_c), 1)} °C` }, { label: 'Battery', read: (record) => `${formatNumber(metricNumber(fleetPayload(record).battery_percent), 0)}%` }, { label: 'Door Open', read: (record) => String(fleetPayload(record).door_open) }, { label: 'Quality', read: (record) => fleetPayload(record).quality_status }, { label: 'Observed At', read: (record) => record.event_at }],
  },
};

function FleetDataPage({ page }: { page: FleetPage }) {
  if (page === 'fleet-overview') return <FleetOverviewPage />;
  if (page === 'customer-operator-assignments') return <CustomerOperatorAssignmentsPage />;
  return <FleetCollectionPage page={page} />;
}

function CustomerOperatorAssignmentsPage() {
  const [dataset, setDataset] = useState<RouteCustomerOperatorDataset>();
  const [pendingOperators, setPendingOperators] = useState<Record<number, RouteCustomerOperatorRecord['operatorName']>>({});
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingCustomerId, setSavingCustomerId] = useState<number>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [requestId, setRequestId] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true); setError(''); setNotice('');
    void api.routeCustomerOperators().then((response) => {
      if (current) { setDataset(response); setPendingOperators({}); }
    }).catch((requestError: unknown) => {
      if (current) setError(requestError instanceof Error ? requestError.message : 'Customer operator assignments could not be loaded.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [requestId]);

  const searchText = searchTerm.trim().toLowerCase();
  const records = (dataset?.records ?? []).filter((record) => !searchText || record.customerName.toLowerCase().includes(searchText) || record.operatorName.includes(searchText));

  async function saveOperator(record: RouteCustomerOperatorRecord) {
    const operatorName = pendingOperators[record.routeCustomerId] ?? record.operatorName;
    if (operatorName === record.operatorName) return;
    setSavingCustomerId(record.routeCustomerId); setError(''); setNotice('');
    try {
      const result = await api.updateRouteCustomerOperator(record.routeCustomerId, operatorName);
      setDataset((current) => !current ? current : result.removedFromScope
        ? { ...current, records: current.records.filter((item) => item.routeCustomerId !== result.record.routeCustomerId), rowCount: Math.max(0, current.rowCount - 1) }
        : { ...current, records: current.records.map((item) => item.routeCustomerId === result.record.routeCustomerId ? result.record : item) });
      setPendingOperators((current) => {
        const next = { ...current };
        delete next[record.routeCustomerId];
        return next;
      });
      const preserved = result.record.confirmedTripCount;
      setNotice(`${result.record.customerName} is now assigned to ${result.record.operatorName}.${preserved ? ` ${preserved} Confirmed ${preserved === 1 ? 'trip was' : 'trips were'} preserved.` : ''}`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Customer operator assignment could not be saved.');
    } finally {
      setSavingCustomerId(undefined);
    }
  }

  return <section className="crm-page fleet-page customer-operator-page"><header className="page-header crm-page-header"><div><span className="eyebrow">FLEET · ADMINISTRATION</span><h1>Customer Operators Assignments</h1><p>Only customers assigned to your signed-in operator are shown. Reassigning a customer transfers its non-Confirmed trips to the selected operator; Confirmed shipment orders retain their existing operator.</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)} disabled={loading || savingCustomerId !== undefined}>↻ &nbsp; Refresh data</button></header><div className="crm-source-bar fleet-source-bar"><span><b>Oracle Autonomous AI Database</b> · FLEETFLOWUSER.FF_ROUTE_CUSTOMERS</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>{notice && <div className="route-page-notice" role="status"><b>Updated</b>{notice}</div>}<section className="panel crm-data-panel"><div className="section-title"><div><h2>Customer operator assignments {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>Choose an operator and save. Confirmed trips are always excluded from the propagation update.</p></div></div>{loading ? <div className="crm-state" role="status">Loading route customer assignments…</div> : error ? <div className="crm-state error" role="alert"><b>Unable to load Customer Operators Assignments</b><p>{error}</p></div> : <><div className="crm-table-toolbar"><label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} placeholder="Search customers or operators" aria-label="Search customer operators" /></label><span className="crm-result-summary">{records.length ? `${records.length} customer ${records.length === 1 ? 'assignment' : 'assignments'}` : 'No matching customers'}</span></div><div className="table-wrap crm-table-wrap"><table className="crm-table customer-operator-table"><thead><tr><th>Customer</th><th>Operator</th><th>Non-Confirmed trips</th><th>Confirmed trips</th><th>Action</th></tr></thead><tbody>{records.map((record) => { const selectedOperator = pendingOperators[record.routeCustomerId] ?? record.operatorName; const changed = selectedOperator !== record.operatorName; const saving = savingCustomerId === record.routeCustomerId; return <tr key={record.routeCustomerId}><td>{record.customerName}</td><td><select value={selectedOperator} onChange={(event) => setPendingOperators((current) => ({ ...current, [record.routeCustomerId]: event.target.value as RouteCustomerOperatorRecord['operatorName'] }))} disabled={savingCustomerId !== undefined}><option value="operator1@mail.com">operator1@mail.com</option><option value="operator2@mail.com">operator2@mail.com</option></select></td><td>{record.mutableTripCount}</td><td>{record.confirmedTripCount}{record.confirmedTripCount > 0 && <small className="customer-operator-preserved">Preserved</small>}</td><td><button className="approve-action customer-operator-save" type="button" onClick={() => void saveOperator(record)} disabled={!changed || savingCustomerId !== undefined}>{saving ? 'Saving…' : 'Save'}</button></td></tr>; })}</tbody></table>{!records.length && <div className="crm-state">No route customers match “{searchTerm}”.</div>}</div></>}</section></section>;
}

function FleetOverviewPage() {
  const [overview, setOverview] = useState<FleetOverview>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [requestId, setRequestId] = useState(0);
  useEffect(() => {
    let current = true;
    setLoading(true); setError('');
    void api.fleetOverview().then((response) => { if (current) setOverview(response); }).catch((requestError: unknown) => {
      if (current) setError(requestError instanceof Error ? requestError.message : 'Fleet overview could not be loaded.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [requestId]);
  const totalRecords = overview ? Object.values(overview.collectionCounts).reduce((total, count) => total + count, 0) : 0;
  const delayRisk = overview?.eventTypes.find((item) => item.label === 'DELAY_RISK')?.count ?? 0;
  const driving = overview?.driverDuties.find((item) => item.label === 'DRIVING')?.count ?? 0;

  return <section className="crm-page fleet-page"><header className="page-header crm-page-header"><div><span className="eyebrow">FLEET</span><h1>Fleet Overview</h1><p>MongoDB Atlas execution evidence across vehicle, trip, driver, and IoT collections.</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)}>↻ &nbsp; Refresh data</button></header><div className="crm-source-bar fleet-source-bar"><span><b>MongoDB Atlas</b> · {overview?.source ?? 'fleetflow_execution'}</span>{overview && <span>Last refreshed {new Date(overview.fetchedAt).toLocaleString()}</span>}</div>{loading ? <div className="crm-state" role="status">Loading MongoDB fleet evidence…</div> : error ? <div className="crm-state error" role="alert"><b>Unable to load Fleet Overview</b><p>{error}</p></div> : overview && <section className="executive-analytics fleet-executive"><div className="analytics-section-heading"><div><span className="eyebrow">FLEET DASHBOARD</span><h2>Execution evidence overview</h2></div><small>{totalRecords} collection records</small></div><div className="executive-metric-grid"><ExecutiveMetric label="Execution records" value={formatNumber(totalRecords, 0)} detail="Across four MongoDB collections" /><ExecutiveMetric label="Delay-risk events" value={formatNumber(delayRisk, 0)} detail="Trip events currently tagged DELAY_RISK" /><ExecutiveMetric label="Drivers driving" value={formatNumber(driving, 0)} detail="Driver-status observations tagged DRIVING" /></div><section className="analytics-charts-section"><div className="analytics-section-heading"><div><span className="eyebrow">FLEET ANALYTICS</span><h2>Event and driver status distribution</h2></div></div><div className="analytics-chart-grid"><HorizontalBarChart title="Trip event types" detail="MongoDB trip-event observations" items={overview.eventTypes.map((item) => ({ label: item.label, value: item.count, note: `${item.count} records` }))} format={(value) => formatNumber(value, 0)} /><HorizontalBarChart title="Driver duty statuses" detail="MongoDB driver-status observations" items={overview.driverDuties.map((item) => ({ label: item.label, value: item.count, note: `${item.count} records` }))} format={(value) => formatNumber(value, 0)} /></div></section><section className="analytics-report"><div className="analytics-section-heading"><div><span className="eyebrow">COLLECTION REPORT</span><h2>Fleet source coverage</h2></div><small>Idempotently seeded MongoDB execution evidence</small></div><div className="analytics-report-table"><table><thead><tr><th>Collection</th><th>Records</th><th>Purpose</th></tr></thead><tbody><tr><td>Vehicle positions</td><td>{overview.collectionCounts.vehiclePositions}</td><td>GPS location and speed</td></tr><tr><td>Trip events</td><td>{overview.collectionCounts.tripEvents}</td><td>Milestone and delay-risk evidence</td></tr><tr><td>Driver statuses</td><td>{overview.collectionCounts.driverStatuses}</td><td>Duty and compliance evidence</td></tr><tr><td>IoT telemetry</td><td>{overview.collectionCounts.iotTelemetry}</td><td>Temperature and device health</td></tr></tbody></table></div></section></section>}</section>;
}

function FleetCollectionPage({ page }: { page: FleetDatasetPage }) {
  const profile = fleetProfiles[page];
  const [requestId, setRequestId] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const { dataset, loading, error, page: selectedPage, setPage: setCurrentPage } = useCatalogPage(`/fleet/${page}`, searchTerm, requestId);
  const totalCount = dataset?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / DATA_PAGE_SIZE));
  const firstRecord = (selectedPage - 1) * DATA_PAGE_SIZE;
  const visibleRecords = dataset?.records ?? [];

  return <section className="crm-page fleet-page"><header className="page-header crm-page-header"><div><span className="eyebrow">FLEET</span><h1>{profile.title}</h1><p>{profile.description}</p></div><button className="outline-button" type="button" onClick={() => setRequestId((value) => value + 1)}>↻ &nbsp; Refresh data</button></header><div className="crm-source-bar fleet-source-bar"><span><b>MongoDB Atlas</b> · {dataset?.source ?? 'fleetflow_execution'}</span>{dataset && <span>Last refreshed {new Date(dataset.fetchedAt).toLocaleString()}</span>}</div>{!loading && dataset?.analytics && <FleetCollectionDashboard profile={profile} analytics={dataset.analytics} />}<section className="panel crm-data-panel"><div className="section-title"><div><h2>{profile.title} records {dataset && <b className="count-badge">{dataset.rowCount}</b>}</h2><p>Read-only MongoDB execution evidence.</p></div></div><div className="crm-table-toolbar"><label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={searchTerm} maxLength={160} onChange={(event) => { setSearchTerm(event.target.value); setCurrentPage(1); }} placeholder={`Search ${profile.title.toLowerCase()}`} aria-label={`Search ${profile.title}`} /></label><span className="crm-result-summary">{loading ? 'Loading records…' : totalCount ? `Showing ${firstRecord + 1}–${Math.min(firstRecord + DATA_PAGE_SIZE, totalCount)} of ${totalCount}` : 'No matching records'} · 10 per page</span></div>{loading ? <div className="crm-state" role="status">Loading MongoDB fleet records…</div> : error ? <div className="crm-state error" role="alert"><b>Unable to load Fleet data</b><p>{error}</p></div> : <><div className="table-wrap crm-table-wrap"><table className="crm-table"><thead><tr>{profile.columns.map((column) => <th key={column.label}>{column.label}</th>)}</tr></thead><tbody>{visibleRecords.map((record, index) => <tr key={String(record.event_id ?? firstRecord + index)}>{profile.columns.map((column) => <td key={column.label}>{formatCrmValue(column.read(record))}</td>)}</tr>)}</tbody></table>{dataset?.rowCount === 0 ? <div className="crm-state">No records were returned from MongoDB.</div> : totalCount === 0 && <div className="crm-state">No records match “{searchTerm}”.</div>}</div><nav className="crm-pagination" aria-label={`${profile.title} pagination`}><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => setCurrentPage(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => setCurrentPage(selectedPage + 1)} disabled={!dataset?.nextCursor}>Next ›</button></div></nav></>}</section></section>;
}

function FleetCollectionDashboard({ profile, analytics }: { profile: FleetProfile; analytics: CatalogAnalytics }) {
  const { count, total, groups, uniqueTrips } = analytics;
  const report = [...groups].sort((left, right) => right.count - left.count);
  const averageMetric = count ? total / count : 0;
  const metricValue = `${formatNumber(averageMetric, 1)} ${profile.metricSuffix}`;
  return <section className="executive-analytics fleet-executive"><div className="analytics-section-heading"><div><span className="eyebrow">FLEET DASHBOARD</span><h2>{profile.title} analytics</h2></div><small>{count} MongoDB observations</small></div><div className="executive-metric-grid"><ExecutiveMetric label="Observed records" value={formatNumber(count, 0)} detail="Current MongoDB collection evidence" /><ExecutiveMetric label={profile.metricLabel} value={metricValue} detail="Mean across the collection" /><ExecutiveMetric label="Distinct trips" value={formatNumber(uniqueTrips, 0)} detail="Trip identifiers represented in this collection" /></div><section className="analytics-charts-section"><div className="analytics-section-heading"><div><span className="eyebrow">CHART</span><h2>{profile.categoryLabel} distribution</h2></div></div><div className="analytics-chart-grid fleet-chart-grid"><HorizontalBarChart title={profile.categoryLabel} detail="Observation count by category" items={report.map((group) => ({ label: group.label, value: group.count, note: `${group.count} records` }))} format={(value) => formatNumber(value, 0)} /><section className="fleet-latest"><span className="eyebrow">LATEST EVIDENCE</span><strong>{report.reduce((latest, entry) => entry.latestPeriod > latest ? entry.latestPeriod : latest, '') || '—'}</strong><small>Most recent observation in the collection</small></section></div></section><section className="analytics-report"><div className="analytics-section-heading"><div><span className="eyebrow">REPORT</span><h2>{profile.categoryLabel} summary</h2></div><small>Aggregated from Read-only fleet evidence</small></div><div className="analytics-report-table"><table><thead><tr><th>{profile.categoryLabel}</th><th>Records</th><th>{profile.metricLabel}</th><th>Latest observation</th></tr></thead><tbody>{report.map((group) => <tr key={group.label}><td>{group.label}</td><td>{formatNumber(group.count, 0)}</td><td>{`${formatNumber(group.total / group.count, 1)} ${profile.metricSuffix}`}</td><td>{group.latestPeriod || '—'}</td></tr>)}</tbody></table></div></section></section>;
}

function formatCrmValue(value: unknown) {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function Kpi({ icon, label, value, delta, detail, tone }: { icon: string; label: string; value: string; delta: string; detail: string; tone: string }) { return <div className="kpi"><div className={`kpi-icon ${tone}`}>{icon}</div><div><div className="kpi-label">{label} <span className="info">i</span></div><div className={`kpi-value ${tone}`}>{value}</div><div className={`kpi-delta ${tone}`}>{delta} <span>{detail}</span></div></div></div>; }

type TripContextEvidenceTone = 'available' | 'unavailable' | 'loading';

function TripContextEvidenceBadge({ detail, label, source, tone }: { detail: string; label: string; source: 'Azure SQL' | 'Databricks' | 'MongoDB'; tone: TripContextEvidenceTone }) {
  const icon = tone === 'available' ? '✓' : tone === 'unavailable' ? '!' : '…';
  return <span className={`trip-context-evidence-badge ${tone}`} title={`${source}: ${detail}`} aria-label={`${source} status: ${label}`}><i aria-hidden="true">{icon}</i><span>{label}</span></span>;
}

function TripContextEvidenceProgress({ source }: { source: 'Azure SQL' | 'Databricks' | 'MongoDB' }) {
  return <span className="trip-context-evidence-progress" role="status" aria-label={`Fetching live data from ${source}`}><span>Fetching {source}…</span><i aria-hidden="true"><b /></i></span>;
}

function DriverTripContextStatus({ error, status }: { error?: string; status?: DriverDispatchStatus }) {
  if (status?.resolution === 'AMBIGUOUS') return <TripContextEvidenceBadge source="MongoDB" tone="unavailable" label="Driver match ambiguous" detail={status.advisory} />;
  if (status) return <TripContextEvidenceBadge source="MongoDB" tone={status.availability === 'AVAILABLE' ? 'available' : 'unavailable'} label={`${status.availability} · ${status.dutyStatus}`} detail={status.advisory} />;
  if (error) return <TripContextEvidenceBadge source="MongoDB" tone="unavailable" label="Live data unavailable" detail={error} />;
  return <TripContextEvidenceProgress source="MongoDB" />;
}

function CustomerTripContextStatus({ error, loading, subscription }: { error?: string; loading: boolean; subscription?: CustomerAccountSubscriptionLookup }) {
  if (loading || !subscription && !error) return <TripContextEvidenceProgress source="Azure SQL" />;
  if (error) return <TripContextEvidenceBadge source="Azure SQL" tone="unavailable" label="Live data unavailable" detail={error} />;
  if (subscription?.resolution === 'AMBIGUOUS') return <TripContextEvidenceBadge source="Azure SQL" tone="unavailable" label="Customer match ambiguous" detail="Multiple Azure SQL accounts match this name. Verify the account before using subscription evidence." />;
  const statuses = [...new Set((subscription?.accounts ?? []).map((account) => account.status.toUpperCase()))];
  if (!statuses.length) return <TripContextEvidenceBadge source="Azure SQL" tone="unavailable" label="Live data unavailable" detail={subscription?.detail ?? 'No Azure SQL customer subscription matched this customer.'} />;
  const isActive = statuses.every((status) => status === 'ACTIVE');
  return <TripContextEvidenceBadge source="Azure SQL" tone={isActive ? 'available' : 'unavailable'} label={isActive ? 'ACTIVE' : 'RENEWAL REQUIRED'} detail={`Azure SQL customer subscription status: ${statuses.join(' / ')}.`} />;
}

function RouteRiskTripContextStatus({ error, loading, lookup, routeRiskLane }: { error?: string; loading: boolean; lookup?: RiskFeatureRouteLookup; routeRiskLane: string }) {
  if (loading || !lookup && !error) return <TripContextEvidenceProgress source="Databricks" />;
  if (error) return <TripContextEvidenceBadge source="Databricks" tone="unavailable" label="Live data unavailable" detail={error} />;
  const evidence = lookup?.record;
  if (!evidence) return <TripContextEvidenceBadge source="Databricks" tone="unavailable" label="Live data unavailable" detail={`No Databricks risk record matches ${routeRiskLane}.`} />;
  const isHighRisk = evidence.riskLevel === 'HIGH';
  const score = riskConfidencePercentage(evidence.confidence);
  return <TripContextEvidenceBadge source="Databricks" tone={isHighRisk ? 'unavailable' : 'available'} label={`${evidence.riskLevel} RISK · ${score}`} detail={`${evidence.tripOrLaneId} is ${evidence.riskLevel} risk with a score of ${score}.`} />;
}

function FleetFlowRouteAgent({ approvalConfirmation, assignment, assignmentError, routeAdvisorRecommendation, details, driverDispatchStatus, onApprove, onRouteAdvisorCompleted, onRouteSelect, routing, selector, trip }: { approvalConfirmation?: string; assignment?: ControlTowerTripAssignment; assignmentError: string; routeAdvisorRecommendation?: RouteAdvisorResponse; details?: SelectedRouteDetails; driverDispatchStatus?: DriverDispatchStatus; onApprove: (routeId: string, comments: string, review: ApprovalEvidence) => Promise<RouteApprovalOutcome>; onRouteAdvisorCompleted: (response: RouteAdvisorResponse) => void; onRouteSelect: (routeId: string) => void; routing?: TripRoutingRecord; selector: RouteSelectorState; trip?: Trip }) {
  const agentDialogRef = useRef<HTMLDialogElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [approverComments, setApproverComments] = useState('');
  const [approvalSubmitting, setApprovalSubmitting] = useState(false);
  const [approvalError, setApprovalError] = useState('');
  const [customerSubscription, setCustomerSubscription] = useState<CustomerAccountSubscriptionLookup>();
  const [customerSubscriptionError, setCustomerSubscriptionError] = useState('');
  const [customerSubscriptionLoading, setCustomerSubscriptionLoading] = useState(false);
  const [costBreakdownExpanded, setCostBreakdownExpanded] = useState(true);
  const [routeRiskFeature, setRouteRiskFeature] = useState<RiskFeatureRouteLookup>();
  const [routeRiskFeatureError, setRouteRiskFeatureError] = useState('');
  const [routeRiskFeatureLoading, setRouteRiskFeatureLoading] = useState(false);
  const generatedApproverCommentRef = useRef('');
  const selectedRoute = details?.advisorRoutes.find((route) => route.routeId === selector.activeRouteId) ?? details?.advisorRoutes.find((route) => route.routeId === details.routeId);
  const routeCostEstimates = (details?.advisorRoutes ?? []).map((route) => ({ route, cost: buildRouteTransportCostBreakdown(route.distanceKm, route.barrierCount) }));
  const tripId = routing?.tripId ?? trip?.tripId;
  const detailsReady = Boolean(details && selectedRoute && details.tripId === tripId && details.advisorRoutes.length >= 3);
  const customerName = routing?.customerName ?? assignment?.customerName ?? (assignmentError ? 'Unavailable' : 'Loading…');
  const equipmentName = routing?.equipmentName ?? assignment?.equipmentName ?? (assignmentError ? 'Unavailable' : 'Loading…');
  const driverName = routing?.driverName ?? assignment?.driverName ?? (assignmentError ? 'Unavailable' : 'Loading…');
  const shipmentAt = routing?.shipmentAt ?? trip?.eta;
  const routeRiskSource = routing?.source ?? trip?.origin;
  const routeRiskDestination = routing?.destination ?? trip?.destination;
  const routeRiskLane = routeRiskSource && routeRiskDestination ? `${routeRiskSource} -> ${routeRiskDestination}` : '';
  const routeRiskForCurrentLane = routeRiskFeature?.tripOrLaneId === routeRiskLane ? routeRiskFeature : undefined;
  const customerSubscriptionPending = Boolean(customerName && customerName !== 'Loading…' && !customerSubscription && !customerSubscriptionError);
  const routeRiskPending = Boolean(routeRiskLane && (routeRiskFeatureLoading || !routeRiskForCurrentLane && !routeRiskFeatureError));
  const liveEvidenceReady = !customerSubscriptionPending && !routeRiskPending && Boolean(driverDispatchStatus || assignmentError);
  const suggestedComments = [driverDispatchStatus?.requiresAlternateDriver ? driverDispatchStatus.approverCommentSuggestion : '', customerSubscriptionRenewalComment(customerSubscription), highRouteRiskComment(routeRiskForCurrentLane?.record)].filter(Boolean).join('\n');
  // A recommendation is deliberately immutable for the selected trip. The operator may
  // inspect and submit any route option without creating another recommendation record.
  const routeAdvisorTripKey = tripId ?? '';
  const routeAdvisorForTrip = Boolean(routeAdvisorTripKey && routeAdvisorRecommendation && routeAdvisorRecommendation.tripRouting.tripId === routeAdvisorTripKey);
  const recommendedRoute = routeAdvisorForTrip ? advisorRecommendedRoute(details?.advisorRoutes, routeAdvisorRecommendation?.answer) : undefined;

  function openAgentDetails() {
    const dialog = agentDialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    setDetailsOpen(true);
  }

  function closeAgentDetails() {
    agentDialogRef.current?.close();
    setDetailsOpen(false);
  }

  useEffect(() => {
    let current = true;
    setCustomerSubscription(undefined);
    setCustomerSubscriptionError('');
    if (!tripId || !customerName || customerName === 'Loading…' || customerName === 'Unavailable') { setCustomerSubscriptionLoading(false); return () => { current = false; }; }
    setCustomerSubscriptionLoading(true);
    void api.customerAccountSubscription(tripId).then((response) => {
      if (current) setCustomerSubscription(response);
    }).catch((error: unknown) => {
      if (current) setCustomerSubscriptionError(error instanceof Error ? error.message : 'Customer subscription could not be loaded from Azure SQL.');
    }).finally(() => { if (current) setCustomerSubscriptionLoading(false); });
    return () => { current = false; };
  }, [customerName, tripId]);

  useEffect(() => {
    let current = true;
    setRouteRiskFeature(undefined);
    setRouteRiskFeatureError('');
    if (!tripId || !routeRiskSource || !routeRiskDestination) { setRouteRiskFeatureLoading(false); return () => { current = false; }; }
    setRouteRiskFeatureLoading(true);
    void api.riskFeatureRoute(tripId).then((response) => {
      if (current) setRouteRiskFeature(response);
    }).catch((error: unknown) => {
      if (current) setRouteRiskFeatureError(error instanceof Error ? error.message : 'Route Risk Features could not be loaded from Databricks.');
    }).finally(() => { if (current) setRouteRiskFeatureLoading(false); });
    return () => { current = false; };
  }, [routeRiskDestination, routeRiskSource, tripId]);

  useEffect(() => {
    generatedApproverCommentRef.current = '';
    setApproverComments('');
    setApprovalSubmitting(false);
    setApprovalError('');
  }, [tripId]);

  useEffect(() => {
    const priorGeneratedComment = generatedApproverCommentRef.current;
    setApproverComments((current) => {
      if (!current || current === priorGeneratedComment) return suggestedComments;
      const additions = suggestedComments.split('\n').filter((comment) => comment && !current.includes(comment));
      return additions.length ? `${current.trim()}\n${additions.join('\n')}` : current;
    });
    generatedApproverCommentRef.current = suggestedComments;
    setApprovalSubmitting(false);
  }, [suggestedComments, tripId]);

  async function submitSelectedRoute() {
    if (!selectedRoute || !detailsReady || !routeAdvisorForTrip || !liveEvidenceReady || approvalSubmitting || approvalConfirmation) return;
    setApprovalError('');
    setApprovalSubmitting(true);
    try {
      const comments = approverComments.trim() || `Dispatcher approved ${selectedRoute.routeName} using the FleetFlow Planner live evidence.`;
      if (!routeAdvisorRecommendation?.approvalProof) {
        setApprovalError('The generated review is unavailable. Refresh the selected trip and try again.');
        return;
      }
      const approval = await onApprove(selectedRoute.routeId, comments, routeAdvisorRecommendation);
      if (!approval?.tripRouting || approval.tripRouting.status !== 'APPROVED') {
        setApprovalError(approval?.error || 'FleetFlow did not confirm the route as APPROVED. No approval was recorded.');
      }
    } catch (error) {
      setApprovalError(error instanceof Error ? error.message : 'FleetFlow could not record this approval.');
    } finally {
      setApprovalSubmitting(false);
    }
  }

  return <dialog ref={agentDialogRef} className="panel fleetflow-route-agent" id="fleetflow-route-agent" aria-label="FleetFlow Planner" onClose={() => setDetailsOpen(false)}>
    <header className="fleetflow-route-agent-header">
      <div><span className="eyebrow">FLEETFLOW PLANNER</span></div>
      <div className="route-agent-header-actions"><span className="agent-live-status"><i /> Live tools</span><button className="route-agent-details-button" type="button" onClick={openAgentDetails}>Show details</button><button className="route-agent-dialog-close" type="button" aria-label="Close agent details" onClick={closeAgentDetails}><span aria-hidden="true">×</span><span>Close</span></button></div>
    </header>

    {!trip ? <div className="route-agent-empty"><span className="eyebrow">AWAITING TRIP</span><p>Select a Dispatch Queue trip to give the agent its Trip ID and live route context.</p></div> : <>
      <section className="route-agent-trip-context" aria-label="Selected trip context">
        <div className="route-agent-trip-title"><div><h3>{routing?.tripRoutingId ? `Trip #${routing.tripRoutingId}` : `Trip ${tripId ?? 'Unavailable'}`}</h3></div></div>
        <div className="selected-trip-route"><div><small>ORIGIN</small><strong>{routing?.source ?? trip.origin}</strong></div><span aria-hidden="true">→</span><div><small>DESTINATION</small><strong>{routing?.destination ?? trip.destination}</strong></div></div>
        <div className="route-agent-context-grid"><div className="route-agent-context-entry"><small>Customer</small><div className="route-agent-context-value"><span>{customerName}</span><CustomerTripContextStatus loading={customerSubscriptionLoading || customerSubscriptionPending} error={customerSubscriptionError} subscription={customerSubscription} /></div></div><span><small>Equipment</small>{equipmentName}</span><div className="route-agent-context-entry"><small>Driver</small><div className="route-agent-context-value"><span>{driverName}</span><DriverTripContextStatus error={assignmentError} status={driverDispatchStatus} /></div></div><span><small>Shipment</small>{shipmentAt ? new Date(shipmentAt).toLocaleString() : 'Unavailable'}</span><div className="route-agent-context-entry route-risk-context"><small>Route</small><div className="route-agent-context-value"><span>{routeRiskLane || 'Route unavailable'}</span><RouteRiskTripContextStatus loading={routeRiskFeatureLoading || routeRiskPending} error={routeRiskFeatureError} lookup={routeRiskForCurrentLane} routeRiskLane={routeRiskLane} /></div></div></div>
      </section>

      <section className="route-agent-advisor" id="route-advisor"><RouteAdvisorInsights tripKey={routeAdvisorTripKey} expectedRevision={routing?.revision} details={details} liveEvidenceReady={liveEvidenceReady} completedRecommendation={routeAdvisorForTrip ? routeAdvisorRecommendation : undefined} onCompleted={onRouteAdvisorCompleted} /></section>

      {routeCostEstimates.length > 0 && <section className="route-agent-cost-breakdown"><button className="route-agent-cost-toggle" type="button" onClick={() => setCostBreakdownExpanded((expanded) => !expanded)} aria-expanded={costBreakdownExpanded}><div><span className="eyebrow">TRANSPORT COST ESTIMATE</span><h3>Cost breakdown by route</h3><p>Compare Primary, Alternative 1, and Alternative 2 with the active route highlighted.</p></div><span>{costBreakdownExpanded ? '⌃ Hide' : '⌄ Show'}</span></button>{costBreakdownExpanded && <><div className="route-agent-cost-grid">{routeCostEstimates.map(({ route, cost }) => <article className="route-agent-cost-card" key={route.routeId}><header><div><span className="eyebrow">{route.routeId === 'primary' ? 'PRIMARY ROUTE' : 'ALTERNATIVE ROUTE'}</span><h4>{route.routeName}</h4></div></header><div className="route-agent-cost-facts"><span><small>Distance</small><b>{cost.routeKm.toFixed(1)} km</b></span><span><small>Drive time</small><b>{routeTime(route.durationMinutes)}</b></span><span><small>Road condition</small><b className={`route-agent-road-condition ${cost.roadCondition.toLowerCase()}`}>{cost.roadCondition} road</b></span><span><small>Barriers</small><b>{cost.barrierCount} barrier{cost.barrierCount === 1 ? '' : 's'}</b></span><span><small>Rate</small><b>{formatUsd(cost.ratePerKm)}/km</b></span></div><dl><div><dt>Freight ({cost.routeKm.toFixed(1)} km × {formatUsd(cost.ratePerKm)}/km)</dt><dd>{formatUsd(cost.total)}</dd></div><div><dt>Fuel surcharge ({(cost.fuelSurchargeRate * 100).toFixed(0)}%)</dt><dd>{formatUsd(cost.fuelSurcharge)}</dd></div><div><dt>Road tax allowance ({formatUsd(cost.roadTaxRatePerKm)}/km)</dt><dd>{formatUsd(cost.roadTax)}</dd></div><div><dt>Toll / access allowance ({cost.barrierCount} × {formatUsd(cost.tollPerBarrier)})</dt><dd>{formatUsd(cost.tollAndAccessCharges)}</dd></div><div><dt>Loading and unloading</dt><dd>{formatUsd(cost.loadingAndUnloading)}</dd></div><div><dt>Cargo insurance ({(cost.cargoInsuranceRate * 100).toFixed(1)}%)</dt><dd>{formatUsd(cost.cargoInsurance)}</dd></div><div className="route-agent-cost-total"><dt>Estimated total</dt><dd>{formatUsd(cost.estimatedTotal)}</dd></div></dl><div className="route-agent-cost-weather"><span className="route-agent-cost-weather-label">LIVE WEATHER DETAILS</span>{route.weather.length ? route.weather.map((sample, index) => <div className="route-agent-weather-row" key={`${route.routeId}-${sample.city}-${index}`}><span>{sample.icon}</span><div><b>{sample.city}</b><small>{sample.condition} · {sample.detail}</small></div><strong>{Math.round(sample.temperature)}°F</strong></div>) : <p className="route-agent-cost-weather-loading">Refreshing this route’s weather…</p>}</div></article>)}</div></>}</section>}

      <section className="route-agent-review">{!detailsReady ? <p className="route-agent-pending">Route evidence is required before the route advisor can recommend a route ID.</p> : !routeAdvisorForTrip ? <p className="route-agent-pending">Preparing the best-route recommendation for operator review…</p> : <section className="route-agent-operator-decision"><span className="eyebrow">ROUTE OPERATOR SUBMISSION</span><label className="route-agent-select-field"><span>Route to submit</span><select value={selectedRoute?.routeId ?? ''} onChange={(event) => onRouteSelect(event.target.value)} disabled={!details?.advisorRoutes.length}>{details?.advisorRoutes.map((route) => <option key={route.routeId} value={route.routeId}>{route.routeId === 'primary' ? 'Primary' : route.routeName}{recommendedRoute?.routeId === route.routeId ? ' (recommended)' : ''}</option>)}</select></label><div className="route-agent-selected-route"><span className="eyebrow">SELECTED ROUTE</span><h3>{selectedRoute?.routeName ?? 'Select a route'}</h3></div><label className="route-agent-comment"><span>Operator comments</span><textarea value={approverComments} onChange={(event) => setApproverComments(event.target.value)} placeholder="Add route-selection rationale or operating instructions…" /></label>{approvalError && <div className="route-agent-error" role="alert"><strong>Approval was not recorded</strong><p>{approvalError}</p></div>}{approvalConfirmation ? <div className="route-approval-confirmation" role="status"><span>✓</span><div><strong>Route approved</strong><p>{approvalConfirmation}</p></div></div> : <button className="route-agent-submit-button" type="button" onClick={() => void submitSelectedRoute()} disabled={!detailsReady || !routeAdvisorForTrip || !liveEvidenceReady || approvalSubmitting}>{approvalSubmitting ? 'Submitting route…' : `Submit ${selectedRoute?.routeName ?? 'selected'} route`}</button>}</section>}</section>
    </>}
  </dialog>;
}

function routeTime(minutes: number) { const hours = Math.floor(minutes / 60), remainder = Math.round(minutes % 60); return hours ? `${hours}h ${remainder}m` : `${remainder}m`; }
function RouteAdvisorInsights({ tripKey, expectedRevision, details, liveEvidenceReady, completedRecommendation, onCompleted }: { tripKey: string; expectedRevision?: string; details?: SelectedRouteDetails; liveEvidenceReady: boolean; completedRecommendation?: RouteAdvisorResponse; onCompleted?: (response: RouteAdvisorResponse) => void }) {
  const [answer, setAnswer] = useState('');
  const [answerTripKey, setAnswerTripKey] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const requestedTripKeyRef = useRef('');
  const activeRequestTripKeyRef = useRef('');
  const routeOptionsReady = details?.advisorRoutes.length === 3;
  const liveWeatherReady = details?.advisorRoutes.length ? details.advisorRoutes.every((route) => route.weather.length > 0) : false;
  const recommendationRoute = details?.advisorRoutes.find((route) => route.routeId === 'primary') ?? details?.advisorRoutes[0];
  const completedAnswer = completedRecommendation?.tripRouting.tripId === tripKey ? completedRecommendation.answer : '';

  useEffect(() => {
    requestedTripKeyRef.current = '';
    activeRequestTripKeyRef.current = '';
    setAnswer(''); setAnswerTripKey(''); setError(''); setLoading(false); setElapsedSeconds(0);
  }, [tripKey]);

  useEffect(() => {
    if (completedAnswer) {
      requestedTripKeyRef.current = tripKey;
      activeRequestTripKeyRef.current = tripKey;
      setAnswer(completedAnswer); setAnswerTripKey(tripKey); setError(''); setLoading(false);
      return;
    }
    if (!details || !tripKey || details.tripId !== tripKey || !routeOptionsReady || !liveWeatherReady || !liveEvidenceReady || requestedTripKeyRef.current === tripKey || activeRequestTripKeyRef.current === tripKey) return;
    const startRequest = () => {
      requestedTripKeyRef.current = tripKey;
      activeRequestTripKeyRef.current = tripKey;
      setLoading(true); setError(''); setElapsedSeconds(0);
      void api.routeAdvisor({ ...details, expectedRevision, routeId: recommendationRoute?.routeId ?? details.routeId, routeName: recommendationRoute?.routeName ?? details.routeName }).then((response) => {
        if (activeRequestTripKeyRef.current === tripKey) { setAnswer(response.answer); setAnswerTripKey(tripKey); onCompleted?.({ ...response, contextKey: tripKey }); }
      }).catch((requestError: unknown) => {
        if (activeRequestTripKeyRef.current === tripKey) setError(requestError instanceof Error ? requestError.message : 'Route advisor is unavailable');
      }).finally(() => {
        if (activeRequestTripKeyRef.current === tripKey) setLoading(false);
      });
    };
    const delay = 0;
    const timer = window.setTimeout(startRequest, delay);
    return () => window.clearTimeout(timer);
  }, [completedAnswer, details, expectedRevision, liveEvidenceReady, onCompleted, recommendationRoute, routeOptionsReady, liveWeatherReady, tripKey]);

  useEffect(() => {
    if (!loading) return;
    const startedAt = Date.now();
    const updateProgress = () => setElapsedSeconds(Math.min(90, Math.floor((Date.now() - startedAt) / 1000)));
    updateProgress();
    const interval = window.setInterval(updateProgress, 1000);
    return () => window.clearInterval(interval);
  }, [loading]);

  const progress = Math.min(99, Math.round((elapsedSeconds / 90) * 100));
  const progressTime = `${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, '0')}`;
  const gatheringProgress = !details ? 10 : !routeOptionsReady ? 30 : !liveWeatherReady ? 55 : !liveEvidenceReady ? 75 : 90;
  const gatheringMessage = !details
    ? 'Loading the selected route and its alternatives…'
    : !routeOptionsReady
      ? 'Preparing the three road-route options…'
      : !liveWeatherReady
        ? 'Gathering weather along every route option…'
        : 'Gathering route risk, customer subscription, and driver evidence…';
  const gatheringActive = !details || !routeOptionsReady || !liveWeatherReady || !liveEvidenceReady;
  const displayedAnswer = completedAnswer || answer;
  const hasAnswer = Boolean(completedAnswer || answer && answerTripKey === tripKey);

  return <div className={`route-advisor-insights ${collapsed ? 'collapsed' : ''}`}>
    <button className="route-advisor-heading route-advisor-toggle" type="button" onClick={() => setCollapsed((value) => !value)} aria-expanded={!collapsed} aria-controls="route-advisor-content">
      <div><span className="eyebrow">ROUTE ADVISOR</span><h3>Best route recommendation</h3></div>
      <span>{collapsed ? '⌄ Show' : '⌃ Hide'}</span>
    </button>
    {!collapsed && <div id="route-advisor-content">
      {hasAnswer ? <div className="route-advisor-message"><span>✦</span><div className="markdown-answer"><ReactMarkdown remarkPlugins={[remarkGfm]}>{displayedAnswer}</ReactMarkdown></div></div>
        : error ? <div className="route-advisor-message error"><b>Route advisor is unavailable</b><p>{error}</p><small>Complete the server-only AI settings, then refresh this insight.</small></div>
          : gatheringActive ? <div className="route-advisor-progress" role="status" aria-live="polite">
            <p><span className="route-advisor-running" aria-hidden="true">◌</span>{gatheringMessage}</p>
            <div className="route-advisor-progress-track" role="progressbar" aria-label="Route advisor evidence gathering progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={gatheringProgress}><i style={{ width: `${gatheringProgress}%` }} /></div>
            <small>{gatheringProgress}% · live evidence in progress</small>
          </div>
            : loading ? <div className="route-advisor-progress" role="status" aria-live="polite">
              <p><span className="route-advisor-running" aria-hidden="true">◌</span>Route advisor is comparing route time, distance, barriers, weather, route risk, subscription, and driver status…</p>
              <div className="route-advisor-progress-track" role="progressbar" aria-label="Best route recommendation progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><i style={{ width: `${progress}%` }} /></div>
              <small>{progressTime} of 1:30 · recommendation in progress</small>
            </div>
              : <div className="route-advisor-progress" role="status" aria-live="polite">
                <p><span className="route-advisor-running" aria-hidden="true">◌</span>Starting the live-evidence route comparison…</p>
                <div className="route-advisor-progress-track" role="progressbar" aria-label="Route advisor startup progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={95}><i style={{ width: '95%' }} /></div>
              </div>}
    </div>}
  </div>;
}


function routeIdFromRecommendation(recommendationMarkdown?: string) {
  if (!recommendationMarkdown) return undefined;
  const normalized = recommendationMarkdown.replace(/[*_`]/g, ' ').replace(/\s+/g, ' ').trim();
  const match = normalized.match(/\b(?:recommended\s+route(?:\s+id)?|recommendation|best\s+route)\s*:\s*(primary(?:\s+route)?|alternative[-\s]*[12])\b/i);
  if (!match) return undefined;
  if (/^primary/i.test(match[1])) return 'primary';
  const alternative = match[1].match(/[12]/)?.[0];
  return alternative ? `alternative-${alternative}` : undefined;
}

function advisorRecommendedRoute(routes: SelectedRouteDetails['advisorRoutes'] | undefined, recommendationMarkdown?: string) {
  const routeId = routeIdFromRecommendation(recommendationMarkdown);
  return routeId ? routes?.find((route) => route.routeId === routeId) : undefined;
}

function routeWeatherSeverity(route: SelectedRouteDetails['advisorRoutes'][number]) {
  return route.weather.reduce((highest, sample) => {
    const condition = (sample.condition + ' ' + sample.detail).toLowerCase();
    const risk = /storm|thunder|snow|ice/.test(condition) ? 4 : /rain|shower|fog/.test(condition) ? 3 : /cloud/.test(condition) ? 1 : 0;
    return Math.max(highest, risk + (sample.wind >= 40 ? 1 : 0));
  }, 0);
}

function customerSubscriptionRenewalComment(subscription?: CustomerAccountSubscriptionLookup) {
  const inactiveStatuses = [...new Set((subscription?.accounts ?? []).map((account) => account.status).filter((status) => status !== 'ACTIVE'))];
  if (!inactiveStatuses.length || !subscription) return '';
  return `Customer subscription renewal required: ${subscription.lookupName} needs to renew their subscription because it has been ${inactiveStatuses.map((status) => status.toLowerCase()).join(' or ')}.`;
}

function riskConfidencePercentage(confidence: number | null) {
  if (!Number.isFinite(confidence)) return 'unavailable';
  const percentage = Math.max(0, Math.min(100, Number(confidence) * 100));
  return `${Number.isInteger(percentage) ? percentage.toFixed(0) : percentage.toFixed(1)}%`;
}

function highRouteRiskComment(evidence?: RiskFeatureRouteEvidence) {
  if (evidence?.riskLevel !== 'HIGH') return '';
  return `High route risk: ${evidence.tripOrLaneId} is HIGH risk with ${riskConfidencePercentage(evidence.confidence)} confidence.`;
}

function downloadMarkdownFile(markdown: string, tripId: string) {
  const safeTripId = tripId.replace(/[^A-Za-z0-9._-]+/g, '-');
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeTripId || 'fleetflow-trip'}-summary.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default App;
