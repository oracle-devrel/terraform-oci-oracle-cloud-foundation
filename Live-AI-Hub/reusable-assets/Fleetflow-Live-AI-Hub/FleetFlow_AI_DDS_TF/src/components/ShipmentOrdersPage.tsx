import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import type { TripRoutingRecord } from '../types';

const shipmentGroups = {
  APPROVED: { title: 'Dispatch Approved', description: 'Trips approved for dispatcher release; confirm the shipment or place it on hold.' },
  CONFIRMED: { title: 'Order Confirmed', description: 'Confirmed shipment orders, retained with their dispatch approval and saved route details.' },
  HOLD: { title: 'On Hold', description: 'Trips placed on hold by the dispatcher, retained with their approved route and shipment details.' },
};

type ShipmentStatus = keyof typeof shipmentGroups;
type ShipmentAction = 'confirm' | 'hold';
type PendingShipment = { tripRoutingId: number; action: ShipmentAction };

export function ShipmentOrdersPage({ refreshToken, onShipmentConfirmed, renderSummary }: {
  refreshToken: number;
  onShipmentConfirmed: () => void;
  renderSummary: (record: TripRoutingRecord, close: () => void) => ReactNode;
}) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<PendingShipment>();
  const [requestId, setRequestId] = useState(0);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [summary, setSummary] = useState<TripRoutingRecord>();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  function refresh() {
    setSummary(undefined);
    setRequestId(id => id + 1);
  }

  async function updateShipment(action: ShipmentAction, record: TripRoutingRecord) {
    setPending({ tripRoutingId: record.tripRoutingId, action });
    setError('');
    setNotice('');
    try {
      const update = action === 'confirm' ? api.confirmShipmentOrder : api.holdShipmentOrder;
      const { record: result } = await update(record.tripRoutingId, record.revision);
      if (result.status !== (action === 'confirm' ? 'CONFIRMED' : 'HOLD')) {
        throw new Error('FleetFlow could not verify the shipment update.');
      }
      setNotice(`Shipment Order #${result.tripRoutingId} is ${action === 'confirm' ? 'confirmed' : 'on hold'}.`);
      onShipmentConfirmed();
      refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Shipment Order could not be updated.');
    } finally {
      setPending(undefined);
    }
  }

  return <section className="crm-page shipping-page shipment-orders-page">
    <header className="page-header crm-page-header">
      <div><span className="eyebrow shipment-orders-eyebrow">ROUTE DISPATCHER</span><h1>Shipment Order</h1><p>Review dispatch-approved trips, then confirm shipment or place the trip on hold.</p></div>
      <button className="outline-button" type="button" onClick={refresh} disabled={Boolean(pending)}>↻ &nbsp; Refresh data</button>
    </header>
    {notice && <div className="route-page-notice" role="status"><b>✓</b> {notice}</div>}
    {error && <div className="panel crm-state error" role="alert">{error}</div>}
    <section className="panel crm-data-panel shipment-order-search-panel"><div className="crm-table-toolbar">
      <label className="crm-search"><span aria-hidden="true">⌕</span><input type="search" value={search} maxLength={160} onChange={event => setSearch(event.target.value)} placeholder="Search shipment orders" aria-label="Search shipment orders" /></label>
      <span className="crm-result-summary">Newest updates first</span>
    </div></section>
    {(Object.keys(shipmentGroups) as ShipmentStatus[]).map(status =>
      <ShipmentOrderGroup key={JSON.stringify([status, query, requestId, refreshToken])} status={status} query={query}
        pending={pending} onViewDetails={setSummary} onUpdate={updateShipment} />)}
    {summary && renderSummary(summary, () => setSummary(undefined))}
  </section>;
}

function ShipmentOrderGroup({ status, query, pending, onViewDetails, onUpdate }: {
  status: ShipmentStatus;
  query: string;
  pending?: PendingShipment;
  onViewDetails: (record: TripRoutingRecord) => void;
  onUpdate: (action: ShipmentAction, record: TripRoutingRecord) => Promise<void>;
}) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.shipmentOrderPage>>>();
  const [error, setError] = useState('');
  const group = shipmentGroups[status];

  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    void api.shipmentOrderPage(status, page - 1, query, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      const lastPage = Math.max(1, Math.ceil(data.totalCount / data.pageSize));
      if (page > lastPage) setPage(lastPage);
      else setResult(data);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Shipment Orders could not be loaded.');
    });
    return () => controller.abort();
  }, [status, page, query, retry]);

  if (error) return <div className="panel crm-state error" role="alert"><b>{group.title}</b><p>{error}</p>
    <button type="button" className="outline-button" onClick={() => setRetry(value => value + 1)}>Try again</button></div>;
  if (!result) return <div className="panel crm-state" role="status">Loading {group.title}…</div>;
  return <ShipmentOrderTable {...group} records={result.records} totalCount={result.totalCount} pageSize={result.pageSize}
    page={page} onPageChange={setPage} onViewDetails={onViewDetails} updatingShipmentOrder={pending}
    onConfirm={status === 'APPROVED' ? record => void onUpdate('confirm', record) : undefined}
    onHold={status === 'APPROVED' ? record => void onUpdate('hold', record) : undefined}
    emptyMessage={query ? `No Shipment Orders match “${query}”.` : 'No Shipment Orders in this group.'} />;
}

function ShipmentOrderTable({ title, description, records, totalCount, pageSize, page, onPageChange, onViewDetails, onConfirm, onHold, updatingShipmentOrder, emptyMessage }: { title: string; description: string; records: TripRoutingRecord[]; totalCount: number; pageSize: number; page: number; onPageChange: (page: number) => void; onViewDetails: (record: TripRoutingRecord) => void; onConfirm?: (record: TripRoutingRecord) => void; onHold?: (record: TripRoutingRecord) => void; updatingShipmentOrder?: { tripRoutingId: number; action: 'confirm' | 'hold' }; emptyMessage: string }) {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const selectedPage = Math.min(page, totalPages);
  const firstRecord = (selectedPage - 1) * pageSize;
  return <section className="panel crm-data-panel shipment-order-table-panel"><div className="section-title"><div><h2>{title} <b className="count-badge shipment-order-count-badge">{totalCount}</b></h2><p>{description}</p></div></div><div className="crm-table-toolbar"><span className="crm-result-summary">{records.length ? `Showing ${firstRecord + 1}–${firstRecord + records.length} of ${totalCount}` : 'No matching records'} · {pageSize} per page</span></div><div className="table-wrap crm-table-wrap"><table className="crm-table route-selected-table"><thead><tr><th>Routing ID</th><th>Trip</th><th>Source → Destination</th><th>Customer</th><th>Driver</th><th>Equipment</th><th>Qty</th><th>Shipment</th><th>Route</th><th>Status</th><th>Approved at</th><th>Last updated</th><th>Actions</th></tr></thead><tbody>{records.map((record) => <tr key={record.tripRoutingId}><td>#{record.tripRoutingId}</td><td>{record.tripId}</td><td>{record.source} <span className="arrow">→</span> {record.destination}</td><td>{record.customerName}</td><td>{record.driverName}</td><td>{record.equipmentName}{record.equipmentTimeSensitive === 'Y' && <small className="time-sensitive">Time-sensitive</small>}</td><td>{record.equipmentQuantity}</td><td>{new Date(record.shipmentAt).toLocaleString()}</td><td>{record.selectedRoute ?? '—'}</td><td><span className={'route-status ' + record.status.toLowerCase()}>{record.status}</span></td><td>{record.approvedAt ? new Date(record.approvedAt).toLocaleString() : '—'}</td><td>{record.updatedAt ? new Date(record.updatedAt).toLocaleString() : '—'}</td><td className="fleet-record-actions shipment-order-actions"><button type="button" onClick={() => onViewDetails(record)} disabled={!record.tripSummaryMarkdown} title={record.tripSummaryMarkdown ? 'View trip details Markdown' : 'No AI Agent Review summary has been saved for this trip'}>View details</button>{onConfirm && <button className="shipment-confirm-action" type="button" onClick={() => void onConfirm(record)} disabled={updatingShipmentOrder !== undefined}>{updatingShipmentOrder?.tripRoutingId === record.tripRoutingId && updatingShipmentOrder.action === 'confirm' ? 'Confirming…' : 'Confirm shipment'}</button>}{onHold && <button className="shipment-hold-action" type="button" onClick={() => void onHold(record)} disabled={updatingShipmentOrder !== undefined}>{updatingShipmentOrder?.tripRoutingId === record.tripRoutingId && updatingShipmentOrder.action === 'hold' ? 'Placing on hold…' : 'On Hold'}</button>}</td></tr>)}</tbody></table>{!records.length && <div className="crm-state">{emptyMessage}</div>}</div><nav className="crm-pagination" aria-label={`${title} Shipment Order pagination`}><span>Page {selectedPage} of {totalPages}</span><div><button type="button" onClick={() => onPageChange(selectedPage - 1)} disabled={selectedPage === 1}>‹ Previous</button><button type="button" onClick={() => onPageChange(selectedPage + 1)} disabled={selectedPage === totalPages}>Next ›</button></div></nav></section>;
}

