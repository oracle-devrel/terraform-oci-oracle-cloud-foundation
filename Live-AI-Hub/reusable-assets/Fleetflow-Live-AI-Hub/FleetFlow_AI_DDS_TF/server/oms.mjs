import { CrmSourceError, getLinkedViewDataset } from './crm.mjs';
export const OMS_SOURCE_QUERIES = Object.freeze({
  salesOrders: 'SELECT * FROM sales_order@AZURE_SQL_LINK;',
  orderLines: 'SELECT * FROM order_line@AZURE_SQL_LINK;',
  deliveryCommitments: 'SELECT * FROM delivery_commitment@AZURE_SQL_LINK;',
});

const DATASETS = Object.freeze({
  'sales-orders': { viewName: 'FLEETFLOW_SALES_ORDER_V', sourceQuery: OMS_SOURCE_QUERIES.salesOrders },
  'order-lines': { viewName: 'FLEETFLOW_ORDER_LINE_V', sourceQuery: OMS_SOURCE_QUERIES.orderLines },
  'delivery-commitments': { viewName: 'FLEETFLOW_DELIVERY_COMMITMENT_V', sourceQuery: OMS_SOURCE_QUERIES.deliveryCommitments },
});

export class OmsSourceError extends CrmSourceError {
  constructor(message, options = {}) { super(message, { code: 'OMS_SOURCE_UNAVAILABLE', statusCode: 503, ...options }); }
}

export async function getOmsDataset(kind, env = process.env) {
  const dataset = DATASETS[kind];
  if (!dataset) throw new OmsSourceError('Unknown OMS dataset.', { code: 'OMS_DATASET_NOT_FOUND', statusCode: 404 });
  try {
    return await getLinkedViewDataset({ ...dataset, source: 'Azure SQL via AZURE_SQL_LINK · OMS' }, env);
  } catch (error) {
    if (error instanceof CrmSourceError && error.code === 'CRM_SOURCE_QUERY_FAILED') {
      throw new OmsSourceError('OMS Azure-link projections are unavailable. Deploy database/oracle_atp/008_oms_azure_views.sql as ADMIN, then refresh this page.', { code: 'OMS_PROJECTION_REQUIRED', statusCode: error.statusCode });
    }
    if (error instanceof CrmSourceError) throw new OmsSourceError(error.message, { code: error.code.replace(/^CRM_/, 'OMS_'), statusCode: error.statusCode });
    throw error;
  }
}
