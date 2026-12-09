import { CRM_PAGE_LOAD_LIMIT, CrmSourceError, getOracleTableDataset } from './crm.mjs';

export const SHIPPING_PAGE_LOAD_LIMIT = CRM_PAGE_LOAD_LIMIT;
export const SHIPPING_SOURCE_QUERIES = Object.freeze({
  inventory: 'SELECT * FROM FLEETFLOWUSER.ff_inventory_availability;',
  routePlans: 'SELECT * FROM FLEETFLOWUSER.ff_route_plan;',
  shipmentOrders: 'SELECT * FROM FLEETFLOWUSER.ff_shipment;',
});

const DATASETS = Object.freeze({
  inventory: { tableName: 'FF_INVENTORY_AVAILABILITY', sourceQuery: SHIPPING_SOURCE_QUERIES.inventory },
  'route-plans': { tableName: 'FF_ROUTE_PLAN', sourceQuery: SHIPPING_SOURCE_QUERIES.routePlans },
  'shipment-orders': { tableName: 'FF_SHIPMENT', sourceQuery: SHIPPING_SOURCE_QUERIES.shipmentOrders },
});

export class ShippingSourceError extends CrmSourceError {
  constructor(message, options = {}) { super(message, { code: 'SHIPPING_SOURCE_UNAVAILABLE', statusCode: 503, ...options }); }
}

export async function getShippingDataset(kind, env = process.env) {
  const dataset = DATASETS[kind];
  if (!dataset) throw new ShippingSourceError('Unknown Shipping dataset.', { code: 'SHIPPING_DATASET_NOT_FOUND', statusCode: 404 });
  try {
    return await getOracleTableDataset({ ...dataset, limit: SHIPPING_PAGE_LOAD_LIMIT }, env);
  } catch (error) {
    if (error instanceof CrmSourceError) throw new ShippingSourceError(error.message, { code: error.code.replace(/^(?:CRM_|ORACLE_)/, 'SHIPPING_'), statusCode: error.statusCode });
    throw error;
  }
}
