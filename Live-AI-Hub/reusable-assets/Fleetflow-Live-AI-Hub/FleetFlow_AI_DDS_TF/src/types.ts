export type FreshnessStatus = 'FRESH' | 'STALE' | 'UNAVAILABLE';
export type QualityStatus = 'VALID' | 'INVALID' | 'PARTIAL';

export interface EvidenceEnvelope {
  sourceSystem: string;
  sourceRecordId: string;
  sourceVersion: string;
  sourceTimestamp: string;
  freshnessStatus: FreshnessStatus;
  qualityStatus: QualityStatus;
  lineage: string[];
}

export interface Alert {
  alertId: string;
  tripId: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  title: string;
  reason: string;
  etaDeltaMinutes: number;
  sourceTimestamp: string;
  freshnessStatus: FreshnessStatus;
  qualityStatus: QualityStatus;
  evidence: EvidenceEnvelope[];
}

export interface Trip {
  tripId: string;
  shipmentId: string;
  origin: string;
  destination: string;
  equipment: string;
  driver: string;
  status: 'AT_RISK' | 'ON_TIME' | 'COMPLETED';
  eta: string;
  etaConfidence: number;
  plannedPickup: string;
  alert?: Alert;
}

export interface TowerSummary {
  dataMode?: 'demo' | 'operational';
  kpis: { onTime: number; activeTrips: number; atRisk: number; deltaOnTime: number; deltaTrips: number; deltaAtRisk: number } | null;
  trips: Trip[];
  sourceHealth: { source: string; status: FreshnessStatus; latencyMs: number; checkedAt: string }[];
  tenant: { customerId: string; regionCode: string; operatingCompany: string } | null;
}

export interface TripRoutingRecord {
  tripRoutingId: number;
  tripId: string;
  source: string;
  destination: string;
  routeCustomerId: number;
  customerName: string;
  operatorName: string;
  routeDriverId: number;
  driverName: string;
  equipmentId: number;
  equipmentName: string;
  equipmentTimeSensitive: string;
  equipmentQuantity: number;
  shipmentAt: string;
  selectedRoute?: string;
  approverComments?: string;
  approverComment?: string;
  approvedBy?: string;
  approvedAt?: string;
  updatedAt?: string;
  revision: string;
  tripStatus?: string;
  tripSummaryMarkdown?: string;
  tripSummaryLlm?: string;
  status: string;
}

export interface TripRoutingBulkChanges {
  source?: string;
  destination?: string;
  routeCustomerId?: number;
  routeDriverId?: number;
  equipmentId?: number;
  equipmentQuantity?: number;
  equipmentTimeSensitive?: 'Y' | 'N';
  shipmentAt?: string;
  status?: 'NEW' | 'RECOMMENDED' | 'APPROVED' | 'CONFIRMED';
}

export interface RouteReferenceOption {
  id: number;
  name: string;
  timeSensitive?: string;
}

export interface TripRoutingDataset {
  records: TripRoutingRecord[];
  rowCount: number;
  source: string;
  sourceQuery: string;
  fetchedAt: string;
  correlationId: string;
}

export interface RouteCustomerOperatorRecord {
  routeCustomerId: number;
  customerName: string;
  operatorName: 'operator1@mail.com' | 'operator2@mail.com';
  mutableTripCount: number;
  confirmedTripCount: number;
}

export interface RouteCustomerOperatorDataset {
  records: RouteCustomerOperatorRecord[];
  rowCount: number;
  source: string;
  sourceQuery: string;
  fetchedAt: string;
  correlationId: string;
}

export interface DispatchQueueDataset {
  records: TripRoutingRecord[];
  page: number;
  pageSize: number;
  totalCount: number;
  source: string;
  fetchedAt: string;
  correlationId: string;
}

export interface ExecutiveDashboard {
  source: string;
  fetchedAt: string;
  pendingShipmentOrders: number;
  approvedShipmentOrders: number;
  newTrips?: number;
  approvedUnconfirmedTrips?: number;
  confirmedTrips?: number;
  heldTrips?: number;
  priorityLanes: Array<{ source: string; destination: string; shipmentCount: number; approvedCount: number; approvalRate: number }>;
  topEquipment: Array<{ equipmentName: string; unitsShipped: number; shipmentOrderCount: number }>;
  timeSensitiveRoutes: Array<Omit<TripRoutingRecord, 'revision'>>;
  operatorRoutes?: TripRoutingRecord[];
  operatorRoutesHasMore?: boolean;
  correlationId: string;
}

export interface TripRoutingReferenceOptions {
  customers: RouteReferenceOption[];
  drivers: RouteReferenceOption[];
  equipments: RouteReferenceOption[];
  correlationId: string;
}

export interface ApprovalEvidence {
  answer: string;
  approvalProof: string;
  approvalTrip: { tripId: string; tripRoutingId: number; revision: string };
}

export interface RouteAdvisorResponse extends ApprovalEvidence {
  model: string;
  status: string;
  tripRouting: TripRoutingRecord;
  contextKey?: string;
}

export interface FleetFlowTripStatusAgentResponse extends ApprovalEvidence {
  status: 'COMPLETED';
  tripId: string;
  correlationId: string;
}

export interface CrmDataset {
  records: Record<string, unknown>[];
  rowCount: number;
  source: string;
  sourceQuery: string;
  fetchedAt: string;
  correlationId: string;
}

export interface CatalogAnalytics {
  count: number;
  total: number;
  confidenceTotal: number;
  highRiskCount: number;
  uniqueTrips: number;
  currency?: string;
  groups: CatalogGroup[];
  secondaryGroups: CatalogGroup[];
}

export interface CatalogGroup {
  label: string;
  count: number;
  total: number;
  confidenceTotal: number;
  latestPeriod: string;
}

export interface CatalogDataset extends CrmDataset {
  totalCount: number;
  pageSize: number;
  nextCursor?: string;
  analytics?: CatalogAnalytics;
}

export interface DdsUser {
  subject: string;
  username: string;
  displayName: string;
  email: string | null;
}

export type CustomerAccountSubscriptionStatus = 'ACTIVE' | 'SUSPENDED' | 'EXPIRED';

export interface CustomerAccountSubscription {
  customerId: string;
  customerName: string;
  regionCode: string;
  status: CustomerAccountSubscriptionStatus;
}

export interface CustomerAccountSubscriptionLookup {
  resolution?: 'MATCHED' | 'AMBIGUOUS' | 'UNAVAILABLE';
  detail?: string;
  lookupName: string;
  accounts: CustomerAccountSubscription[];
  source: string;
  fetchedAt: string;
  correlationId: string;
}

export interface RiskFeatureUpdate {
  tripOrLaneId: string;
  periodStart: string;
  periodEnd: string;
  featureCode: string;
  featureDefinition: string;
  value: number;
  unit: string;
  confidence: number;
  modelVersion: string;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  freshnessStatus: 'FRESH' | 'STALE' | 'UNAVAILABLE';
  qualityStatus: 'VALID' | 'INVALID' | 'PARTIAL';
  lineageJson: string;
}

export interface RiskFeatureRouteEvidence {
  tripOrLaneId: string;
  riskLevel: string;
  confidence: number | null;
}

export interface RiskFeatureRouteLookup {
  tripOrLaneId: string;
  record?: RiskFeatureRouteEvidence;
  source: string;
  fetchedAt: string;
  correlationId: string;
}

export interface FleetOverview {
  source: string;
  fetchedAt: string;
  collectionCounts: { vehiclePositions: number; tripEvents: number; driverStatuses: number; iotTelemetry: number };
  eventTypes: Array<{ label: string; count: number }>;
  driverDuties: Array<{ label: string; count: number }>;
  correlationId: string;
}

export interface ControlTowerTripAssignment {
  tripId: string;
  customerName: string;
  driverName: string;
  equipmentName: string;
  equipmentTimeSensitive: string;
  correlationId: string;
}

export interface DriverDispatchStatus {
  resolution?: 'MATCHED' | 'AMBIGUOUS' | 'UNAVAILABLE';
  driverName: string;
  dutyStatus: string;
  complianceStatus: string;
  hoursRemaining: number | null;
  eventAt?: string;
  availability: 'AVAILABLE' | 'UNAVAILABLE';
  requiresAlternateDriver: boolean;
  advisory: string;
  approverCommentSuggestion: string;
  correlationId: string;
}

export interface OperatingLocationRecord {
  routeId: number;
  originRegion: string;
  destinationRegion: string;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingLocationsDataset {
  records: OperatingLocationRecord[];
  rowCount: number;
  source: string;
  fetchedAt: string;
  correlationId: string;
}

export interface OperatingLocationInput {
  originRegion: string;
  destinationRegion: string;
}
