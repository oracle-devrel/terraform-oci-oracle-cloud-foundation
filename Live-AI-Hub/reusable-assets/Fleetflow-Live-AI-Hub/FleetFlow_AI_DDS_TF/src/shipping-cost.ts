export interface RoadTransportCost {
  roadCondition: 'Good' | 'Average' | 'Bad';
  ratePerKm: number;
  total: number;
}

export interface RouteTransportCostBreakdown extends RoadTransportCost {
  routeKm: number;
  barrierCount: number;
  fuelSurchargeRate: number;
  fuelSurcharge: number;
  roadTaxRatePerKm: number;
  roadTax: number;
  tollPerBarrier: number;
  tollAndAccessCharges: number;
  loadingAndUnloading: number;
  cargoInsuranceRate: number;
  cargoInsurance: number;
  estimatedTotal: number;
}

export interface ShippingCostItem {
  name: string;
  quantity: number;
  approximateUnitWeightKg: number;
  approximateWeightKg: number;
  estimatedUnitCost: number;
  estimatedItemCost: number;
}

export interface ShippingCostEstimate {
  items: ShippingCostItem[];
  loadCount: number;
  routeKm: number;
  roadCondition: RoadTransportCost['roadCondition'];
  ratePerKm: number;
  itemSubtotal: number;
  totalApproximateWeightKg: number;
  truckFreight: number;
  itemTaxRate: number;
  itemTax: number;
  freightTaxRate: number;
  freightTax: number;
  totalTax: number;
  overallShippingCost: number;
}

type CargoProfileItem = {
  name: string;
  unitsPerLoad: number;
  approximateUnitWeightKg: number;
  estimatedUnitCost: number;
};

type CargoProfile = {
  matches: RegExp;
  items: CargoProfileItem[];
};

const CARGO_PROFILES: CargoProfile[] = [
  { matches: /food|grocer|fisher|wine|beverage|perishable/i, items: [
    { name: 'Temperature-controlled pallet', approximateUnitWeightKg: 360, estimatedUnitCost: 1_080, unitsPerLoad: 16 },
    { name: 'Insulated shipping carton', approximateUnitWeightKg: 12, estimatedUnitCost: 72, unitsPerLoad: 48 },
  ] },
  { matches: /television|electronic/i, items: [
    { name: 'Consumer electronics pallet', approximateUnitWeightKg: 420, estimatedUnitCost: 2_400, unitsPerLoad: 14 },
    { name: 'Protected accessory carton', approximateUnitWeightKg: 12, estimatedUnitCost: 185, unitsPerLoad: 56 },
  ] },
  { matches: /fridge|appliance/i, items: [
    { name: 'Appliance pallet', approximateUnitWeightKg: 340, estimatedUnitCost: 1_750, unitsPerLoad: 12 },
    { name: 'Appliance parts crate', approximateUnitWeightKg: 65, estimatedUnitCost: 420, unitsPerLoad: 12 },
  ] },
  { matches: /furniture/i, items: [
    { name: 'Furniture crate', approximateUnitWeightKg: 420, estimatedUnitCost: 1_350, unitsPerLoad: 10 },
    { name: 'Protective furniture package', approximateUnitWeightKg: 55, estimatedUnitCost: 240, unitsPerLoad: 20 },
  ] },
  { matches: /industrial|construction|heavy metal/i, items: [
    { name: 'Industrial material pallet', approximateUnitWeightKg: 550, estimatedUnitCost: 2_150, unitsPerLoad: 12 },
    { name: 'Component crate', approximateUnitWeightKg: 80, estimatedUnitCost: 640, unitsPerLoad: 16 },
  ] },
  { matches: /liquid|bulk/i, items: [
    { name: 'Sealed liquid bulk tote', approximateUnitWeightKg: 900, estimatedUnitCost: 1_600, unitsPerLoad: 10 },
    { name: 'Sealed drum', approximateUnitWeightKg: 45, estimatedUnitCost: 190, unitsPerLoad: 20 },
  ] },
  { matches: /radio.?active/i, items: [
    { name: 'Shielded controlled-material container', approximateUnitWeightKg: 700, estimatedUnitCost: 8_500, unitsPerLoad: 8 },
    { name: 'Compliance overpack', approximateUnitWeightKg: 90, estimatedUnitCost: 950, unitsPerLoad: 12 },
  ] },
];

const DEFAULT_CARGO_PROFILE: CargoProfile = { matches: /.*/, items: [
  { name: 'General freight pallet', approximateUnitWeightKg: 500, estimatedUnitCost: 1_250, unitsPerLoad: 15 },
  { name: 'General freight carton', approximateUnitWeightKg: 18, estimatedUnitCost: 135, unitsPerLoad: 30 },
] };

export function roadTransportCost(distanceKm: number, barrierCount: number): RoadTransportCost {
  const safeBarrierCount = Number.isFinite(barrierCount) ? Math.max(0, Math.floor(barrierCount)) : 0;
  const safeDistanceKm = Number.isFinite(distanceKm) ? Math.max(0, distanceKm) : 0;
  const roadCondition = safeBarrierCount >= 3 ? 'Bad' : safeBarrierCount >= 1 ? 'Average' : 'Good';
  const ratePerKm = roadCondition === 'Good' ? 2.8 : roadCondition === 'Average' ? 2 : 1.25;
  return { roadCondition, ratePerKm, total: safeDistanceKm * ratePerKm };
}

export function buildRouteTransportCostBreakdown(distanceKm: number, barrierCount: number): RouteTransportCostBreakdown {
  const routeKm = Number.isFinite(distanceKm) ? Math.max(0, distanceKm) : 0;
  const safeBarrierCount = Number.isFinite(barrierCount) ? Math.max(0, Math.floor(barrierCount)) : 0;
  const freight = roadTransportCost(routeKm, safeBarrierCount);
  const fuelSurchargeRate = 0.12;
  const roadTaxRatePerKm = 0.05;
  const tollPerBarrier = 8;
  const loadingAndUnloading = 35;
  const cargoInsuranceRate = 0.015;
  const fuelSurcharge = freight.total * fuelSurchargeRate;
  const roadTax = routeKm * roadTaxRatePerKm;
  const tollAndAccessCharges = safeBarrierCount * tollPerBarrier;
  const cargoInsurance = freight.total * cargoInsuranceRate;
  return {
    ...freight,
    routeKm,
    barrierCount: safeBarrierCount,
    fuelSurchargeRate,
    fuelSurcharge,
    roadTaxRatePerKm,
    roadTax,
    tollPerBarrier,
    tollAndAccessCharges,
    loadingAndUnloading,
    cargoInsuranceRate,
    cargoInsurance,
    estimatedTotal: freight.total + fuelSurcharge + roadTax + tollAndAccessCharges + loadingAndUnloading + cargoInsurance,
  };
}

export function buildShippingCostEstimate({ barrierCount, distanceKm, equipmentName, equipmentQuantity }: {
  barrierCount: number;
  distanceKm: number;
  equipmentName: string;
  equipmentQuantity: number;
}): ShippingCostEstimate {
  const loadCount = Number.isFinite(equipmentQuantity) ? Math.max(1, Math.round(equipmentQuantity)) : 1;
  const profile = CARGO_PROFILES.find((candidate) => candidate.matches.test(equipmentName)) ?? DEFAULT_CARGO_PROFILE;
  const items = profile.items.map((item) => {
    const quantity = item.unitsPerLoad * loadCount;
    return {
      name: item.name,
      quantity,
      approximateUnitWeightKg: item.approximateUnitWeightKg,
      approximateWeightKg: quantity * item.approximateUnitWeightKg,
      estimatedUnitCost: item.estimatedUnitCost,
      estimatedItemCost: quantity * item.estimatedUnitCost,
    };
  });
  const transport = roadTransportCost(distanceKm, barrierCount);
  const itemSubtotal = items.reduce((total, item) => total + item.estimatedItemCost, 0);
  const itemTaxRate = 0.0625;
  const freightTaxRate = 0;
  const itemTax = itemSubtotal * itemTaxRate;
  const truckFreight = transport.total * loadCount;
  const freightTax = truckFreight * freightTaxRate;

  return {
    items,
    loadCount,
    routeKm: Math.max(0, distanceKm),
    roadCondition: transport.roadCondition,
    ratePerKm: transport.ratePerKm,
    itemSubtotal,
    totalApproximateWeightKg: items.reduce((total, item) => total + item.approximateWeightKg, 0),
    truckFreight,
    itemTaxRate,
    itemTax,
    freightTaxRate,
    freightTax,
    totalTax: itemTax + freightTax,
    overallShippingCost: itemSubtotal + truckFreight + itemTax + freightTax,
  };
}

type ApprovalReportRoute = { routeId: string; routeName: string; distanceKm: number; barrierCount: number };
type ApprovalReportEquipment = { equipmentName: string; equipmentQuantity: number };

export function formatUsd(value: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
}

function shippingCostEstimateMarkdown(route: ApprovalReportRoute, tripRouting: ApprovalReportEquipment) {
  const estimate = buildShippingCostEstimate({ barrierCount: route.barrierCount, distanceKm: route.distanceKm, equipmentName: tripRouting.equipmentName, equipmentQuantity: tripRouting.equipmentQuantity });
  const items = [
    '| Shipping item | Quantity | Approx. weight | Est. unit value | Est. item cost |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...estimate.items.map((item) => `| ${item.name} | ${item.quantity.toLocaleString()} | ${item.approximateWeightKg.toLocaleString()} kg | ${formatUsd(item.estimatedUnitCost)} | ${formatUsd(item.estimatedItemCost)} |`),
  ].join('\n');
  return [
    `- **Equipment:** ${tripRouting.equipmentName.replace(/\s+/g, ' ').trim()}`,
    `- **Truck loads:** ${estimate.loadCount}`,
    `- **Road condition:** ${estimate.roadCondition}`,
    '',
    items,
    '',
    `- **Cargo subtotal:** ${formatUsd(estimate.itemSubtotal)}`,
    `- **Approx. cargo weight:** ${estimate.totalApproximateWeightKg.toLocaleString()} kg`,
    `- **Truck freight:** ${estimate.routeKm.toFixed(1)} km × ${formatUsd(estimate.ratePerKm)}/km × ${estimate.loadCount} = **${formatUsd(estimate.truckFreight)}**`,
    `- **Item tax:** ${(estimate.itemTaxRate * 100).toFixed(2)}% = ${formatUsd(estimate.itemTax)}`,
    `- **Freight tax:** ${(estimate.freightTaxRate * 100).toFixed(0)}% = ${formatUsd(estimate.freightTax)}`,
    `- **Overall shipping cost:** **${formatUsd(estimate.overallShippingCost)}**`,
    '',
    '*Planning estimate only — cargo quantities, weights, and values are estimated from the selected equipment profile. The 6.25% item tax and 0% freight-tax treatment are assumptions; validate taxability and final pricing for the shipping jurisdiction before invoicing.*',
  ].join('\n');
}

export function buildFleetFlowTripApprovalSummary({
  agentReport, approverComments, route, trip, tripRouting, provenance,
}: {
  agentReport: string;
  approverComments: string;
  route: ApprovalReportRoute;
  trip: { tripId: string };
  tripRouting: ApprovalReportEquipment;
  provenance?: { source: string; revision: string; reportHash: string };
}) {
  return [
    '# FleetFlow Trip Approval Summary',
    ...(provenance ? [
      '## Review provenance',
      `- **Generated by:** ${provenance.source}\n- **Reviewed revision:** ${provenance.revision}\n- **Generated text SHA-256:** ${provenance.reportHash}`,
    ] : []),
    '## Live trip status report',
    agentReport.trim().split('\n').map(line => `> ${line}`).join('\n'),
    '## Route approved',
    `- **Trip ID:** ${trip.tripId}\n- **Approved route:** ${route.routeName}\n- **Route ID:** ${route.routeId}\n- **Approval status:** APPROVED`,
    '## SHIPPING ITEMS & COST ESTIMATE',
    shippingCostEstimateMarkdown(route, tripRouting),
    '## Approver comments',
    approverComments.trim().split('\n').map(line => `> ${line}`).join('\n'),
  ].join('\n\n');
}
