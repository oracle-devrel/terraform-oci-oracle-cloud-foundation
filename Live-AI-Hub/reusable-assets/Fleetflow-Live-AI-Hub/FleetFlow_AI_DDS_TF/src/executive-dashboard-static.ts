import type { ExecutiveDashboard } from './types';

/**
 * Bundled first-paint data for the Executive Dashboard.
 *
 * This keeps the home page useful while the user decides whether a live
 * Oracle refresh is needed. The Refresh button replaces it with the API
 * response from the current source systems.
 */
export const STATIC_EXECUTIVE_DASHBOARD: ExecutiveDashboard = {
  source: 'FleetFlow bundled Executive Dashboard snapshot',
  fetchedAt: '2026-09-30T06:00:00.000Z',
  pendingShipmentOrders: 18,
  approvedShipmentOrders: 42,
  priorityLanes: [
    { source: 'Dallas, TX', destination: 'Chicago, IL', shipmentCount: 13, approvedCount: 12, approvalRate: 92.3 },
    { source: 'Atlanta, GA', destination: 'New York, NY', shipmentCount: 9, approvedCount: 8, approvalRate: 88.9 },
    { source: 'Phoenix, AZ', destination: 'Denver, CO', shipmentCount: 5, approvedCount: 4, approvalRate: 80 },
    { source: 'Seattle, WA', destination: 'Boise, ID', shipmentCount: 4, approvedCount: 4, approvalRate: 100 },
  ],
  topEquipment: [
    { equipmentName: "53' Reefer", unitsShipped: 96, shipmentOrderCount: 16 },
    { equipmentName: "53' Dry Van", unitsShipped: 74, shipmentOrderCount: 14 },
    { equipmentName: "48' Dry Van", unitsShipped: 52, shipmentOrderCount: 8 },
  ],
  timeSensitiveRoutes: [
    {
      tripRoutingId: 1048,
      tripId: 'FF1048',
      source: 'Dallas, TX',
      destination: 'Chicago, IL',
      routeCustomerId: 1001,
      customerName: 'Northstar Retail',
      operatorName: 'operator1@mail.com',
      routeDriverId: 201,
      driverName: 'M. Johnson',
      equipmentId: 301,
      equipmentName: "53' Reefer",
      equipmentTimeSensitive: 'Y',
      equipmentQuantity: 4,
      shipmentAt: '2026-09-30T10:00:00.000Z',
      status: 'NEW',
    },
    {
      tripRoutingId: 1055,
      tripId: 'FF1055',
      source: 'Phoenix, AZ',
      destination: 'Denver, CO',
      routeCustomerId: 1002,
      customerName: 'Summit Foods',
      operatorName: 'operator2@mail.com',
      routeDriverId: 202,
      driverName: 'T. Brooks',
      equipmentId: 302,
      equipmentName: "53' Dry Van",
      equipmentTimeSensitive: 'Y',
      equipmentQuantity: 2,
      shipmentAt: '2026-09-30T12:00:00.000Z',
      status: 'NEW',
    },
    {
      tripRoutingId: 1023,
      tripId: 'FF1023',
      source: 'Atlanta, GA',
      destination: 'New York, NY',
      routeCustomerId: 1003,
      customerName: 'Metro Distribution',
      operatorName: 'operator1@mail.com',
      routeDriverId: 203,
      driverName: 'R. Patel',
      equipmentId: 303,
      equipmentName: "48' Dry Van",
      equipmentTimeSensitive: 'Y',
      equipmentQuantity: 3,
      shipmentAt: '2026-09-30T14:00:00.000Z',
      status: 'NEW',
    },
  ],
  correlationId: 'static-executive-dashboard',
};
