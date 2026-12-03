import { useEffect, useRef, useState } from 'react';
import type { Trip } from '../types';

// The former item is a transparent demonstration web map.  The Control Panel
// needs a routable basemap, so use the ArcGIS public streets basemap rather
// than an item which renders no operational context.
const CONTROL_PANEL_BASEMAP = 'arcgis/streets';
const ROUTE_LAYER_ID = '1607ad700759418095e696bc387a1ff6';
const ROUTE_SERVICE_URL = 'https://route-api.arcgis.com/arcgis/rest/services/World/Route/NAServer/Route_World';
const GEOCODER_URL = 'https://geocode-api.arcgis.com/arcgis/rest/services/World/GeocodeServer';
const REVERSE_GEOCODER_URL = 'https://api.bigdatacloud.net/data/reverse-geocode-client';
const TRUCK_TRACKING_ZOOM = 6;
// This top-down truck faces east at 0°. Unlike a side-view truck, it stays
// visually upright when the marker rotates to follow westbound or curved roads.
const TRUCK_ICON_URL = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="5" y="13" width="32" height="38" rx="6" fill="#c74634"/><rect x="9" y="18" width="24" height="28" rx="3" fill="#df6250"/><path d="M37 18h12l9 10v8L49 46H37z" fill="#c74634"/><path d="M41 23h8l5 7v4l-5 7h-8z" fill="#f5b7ad"/><path d="M44 26h6l2 4v4l-2 4h-6z" fill="#fff" opacity=".72"/><rect x="10" y="9" width="13" height="5" rx="2" fill="#312d2a"/><rect x="10" y="50" width="13" height="5" rx="2" fill="#312d2a"/><rect x="32" y="9" width="13" height="5" rx="2" fill="#312d2a"/><rect x="32" y="50" width="13" height="5" rx="2" fill="#312d2a"/><circle cx="57" cy="29" r="2" fill="#f0b23d"/><circle cx="57" cy="35" r="2" fill="#f0b23d"/></svg>')}`;
const ROADWORK_ICON_URL = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 64 64%22%3E%3Ccircle cx=%2232%22 cy=%2232%22 r=%2229%22 fill=%22%23f0b23d%22 stroke=%22%23312d2a%22 stroke-width=%224%22/%3E%3Ccircle cx=%2228%22 cy=%2217%22 r=%226%22 fill=%22%23312d2a%22/%3E%3Cpath fill=%22%23312d2a%22 d=%22M24 25h9l7 11-4 3-5-7-3 9-5-2 4-11zM16 46h32v6H16z%22/%3E%3C/svg%3E';
const BROKEN_ROAD_ICON_URL = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 64 64%22%3E%3Ccircle cx=%2232%22 cy=%2232%22 r=%2229%22 fill=%22%23c74634%22 stroke=%22%23312d2a%22 stroke-width=%224%22/%3E%3Cpath fill=%22%23fff%22 d=%22M29 9h9l-4 13 8 3-13 15 5 3-8 12 2-13-9-3 13-15-5-3z%22/%3E%3C/svg%3E';

type Coordinate = [number, number];
type SpatialReference = { isWebMercator?: boolean; toJSON?: () => unknown; wkid?: number };
type RouteGeometry = { paths: Coordinate[][]; spatialReference?: SpatialReference; type: 'polyline' };
type RouteMetrics = { distanceKm: number; durationMinutes: number; isEstimate: boolean };
type RouteOption = RouteMetrics & { color: string; geometry: RouteGeometry; id: string; name: string };
type BarrierFeature = { attributes: { Name: string; ObjectID: number }; geometry: RouteGeometry };
type WeatherSample = RouteWeatherDetail & { code: number };
type RouteAttributes = Record<string, unknown>;

export type RouteWeatherDetail = { city: string; condition: string; detail: string; icon: string; temperature: number; wind: number };
export type AdvisorRouteDetails = RouteMetrics & {
  barrierCount: number;
  routeId: string;
  routeName: string;
  weather: RouteWeatherDetail[];
};
export type SelectedRouteDetails = RouteMetrics & {
  destination: string;
  primaryBarrierCount: number;
  routeId: string;
  routeName: string;
  advisorRoutes: AdvisorRouteDetails[];
  tripId: string;
  weather: RouteWeatherDetail[];
  origin: string;
};
export type RouteSelectorState = { activeRouteId: string; options: { id: string; name: string }[] };

// Oracle location names are user-maintained, while the original demo trips used
// abbreviated city/state labels.  Keep both forms in one normalized registry so
// a Dispatch Queue row always has geometry for the existing routing workflow.
const cityCoordinates: Record<string, Coordinate> = {
  'dallas tx': [-96.797, 32.7767], 'dallas texas': [-96.797, 32.7767],
  'chicago il': [-87.6298, 41.8781], 'chicago illinois': [-87.6298, 41.8781],
  'atlanta ga': [-84.388, 33.749], 'atlanta georgia': [-84.388, 33.749],
  'new york ny': [-74.006, 40.7128], 'new york new york': [-74.006, 40.7128],
  'phoenix az': [-112.074, 33.4484], 'phoenix arizona': [-112.074, 33.4484],
  'pheonix ymca camp': [-112.074, 33.4484], 'phoenix ymca camp': [-112.074, 33.4484],
  'denver co': [-104.9903, 39.7392], 'denver colorado': [-104.9903, 39.7392],
  'denver city texas': [-102.8294, 32.9643],
  'seattle wa': [-122.3321, 47.6062], 'seattle washington': [-122.3321, 47.6062],
  'boise id': [-116.2023, 43.615], 'boise idaho': [-116.2023, 43.615],
  'san francisco california': [-122.4194, 37.7749],
  'san diego california': [-117.1611, 32.7157],
  'los angeles california': [-118.2437, 34.0522],
  'ensenada baja california': [-116.5997, 31.8667],
  washington: [-77.0369, 38.9072],
};

type ArcGisConstructor = new (properties: Record<string, unknown>) => unknown;
type ArcGisGraphic = { geometry: unknown; popupTemplate?: unknown; symbol?: unknown };
type ArcGisPictureMarkerSymbol = { angle: number };
type ArcGisLayer = { load?: () => Promise<void>; visible?: boolean };
type ArcGisGraphicsLayer = ArcGisLayer & { addMany: (items: unknown[]) => void; removeAll: () => void };
type ArcGisRouteLayer = ArcGisLayer & {
  routeInfo?: { attributes?: RouteAttributes; geometry?: RouteGeometry; totalDistance?: number; totalDuration?: number };
  solve: (options: { apiKey: string }) => Promise<unknown>;
  stops: { addMany: (stops: unknown[]) => void; removeAll: () => void };
  update: (result: unknown) => void;
};
type ArcGisView = { goTo: (target: unknown, options?: { duration?: number }) => unknown; padding?: { bottom?: number; left?: number; right?: number; top?: number }; zoom: number };
type ArcGisMapElement = HTMLElement & { map: { add: (layer: ArcGisLayer) => void; remove: (layer: ArcGisLayer) => void }; view: ArcGisView; viewOnReady: () => Promise<void> };
type ArcGisRuntime = { import: (moduleId: string) => Promise<unknown> };
type ArcGisModules = {
  Graphic: ArcGisConstructor; Point: ArcGisConstructor; Polyline: ArcGisConstructor;
  PictureMarkerSymbol: ArcGisConstructor; SimpleLineSymbol: ArcGisConstructor; SimpleMarkerSymbol: ArcGisConstructor;
  webMercatorUtils: { webMercatorToGeographic: (point: unknown) => { x: number; y: number } };
};
type Locator = { locationToAddress: (url: string, options: { apiKey: string; location: { latitude: number; longitude: number }; locationType: string }) => Promise<{ address?: string; attributes?: Record<string, string | undefined> }> };

function runtime() { return (window as Window & { $arcgis?: ArcGisRuntime }).$arcgis; }
function safeRouteErrorMessage(value: unknown) {
  return String(value ?? '')
    .replace(/token(?:=|%3D)[^&\s,;]+/gi, 'token=[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/https?:\/\/\S+/gi, '[service URL]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}
function routeServiceFailure(error: unknown) {
  if (error && typeof error === 'object') {
    const failure = error as { code?: unknown; name?: unknown; message?: unknown };
    const code = Number(failure.code);
    if (Number.isInteger(code) && code > 0) {
      if (code === 498 || code === 499) return `ArcGIS rejected the API key (code ${code})`;
      if (code === 401 || code === 403) return `ArcGIS denied access (code ${code})`;
      return `ArcGIS returned error ${code}${failure.message ? `: ${safeRouteErrorMessage(failure.message)}` : ''}`;
    }
    if (/failed to fetch|network|load failed/i.test(`${String(failure.name ?? '')} ${String(failure.message ?? '')}`)) return 'network request failed';
    const message = safeRouteErrorMessage(failure.message);
    if (message) return message;
  }
  return 'request failed';
}
let arcGisSdk: Promise<void> | undefined;
function waitForArcGisMapElement(timeoutMs = 20_000) {
  if (customElements.get('arcgis-map') && runtime()) return Promise.resolve();
  if (arcGisSdk) return arcGisSdk;
  // Module scripts can define <arcgis-map> before the SDK finishes exposing
  // window.$arcgis. Start loading only when a map is mounted.
  const script = document.createElement('script');
  script.type = 'module';
  script.src = 'https://js.arcgis.com/5.1/';
  arcGisSdk = new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let timer: number;
    function fail() {
      clearTimeout(timer);
      reject(new Error('The ArcGIS Maps SDK could not load. Check network access to js.arcgis.com.'));
    }
    const check = () => {
      if (customElements.get('arcgis-map') && runtime()) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        fail();
        return;
      }
      timer = window.setTimeout(check, 50);
    };
    script.addEventListener('error', fail, { once: true });
    document.head.append(script);
    check();
  }).catch(error => {
    script.remove();
    arcGisSdk = undefined;
    throw error;
  });
  return arcGisSdk;
}
function locationKey(location: string) { return location.toLocaleLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim(); }
function locations(trip: Trip | undefined) {
  if (!trip) return undefined;
  const origin = cityCoordinates[locationKey(trip.origin)], destination = cityCoordinates[locationKey(trip.destination)];
  return origin && destination ? [origin, destination] as [Coordinate, Coordinate] : undefined;
}
function guideGeometry(trip: Trip) {
  const routePoints = locations(trip);
  return routePoints ? { type: 'polyline' as const, paths: [routePoints], spatialReference: { wkid: 4326 } } : undefined;
}
function pointAt(geometry: RouteGeometry, fraction: number): Coordinate | undefined {
  const path = geometry.paths[0];
  if (!path?.length) return undefined;
  if (path.length === 1) return path[0];
  const position = Math.max(0, Math.min(1, fraction)) * (path.length - 1), index = Math.floor(position);
  const current = path[index], next = path[Math.min(path.length - 1, index + 1)], ratio = position - index;
  return [current[0] + (next[0] - current[0]) * ratio, current[1] + (next[1] - current[1]) * ratio];
}
function truckHeadingAngle(geometry: RouteGeometry, fraction: number) {
  const path = geometry.paths[0];
  if (!path || path.length < 2) return 0;
  // The marker artwork faces east at 0°. PictureMarkerSymbol angles rotate
  // clockwise relative to the screen, so invert the map's northing axis here.
  // Sample a small local run of road rather than every vertex to avoid visual
  // vibration from the tiny geometry segments returned by the route service.
  const segmentFraction = Math.max(4 / (path.length - 1), .004);
  const point = pointAt(geometry, fraction);
  const next = pointAt(geometry, Math.min(1, fraction + segmentFraction));
  const previous = pointAt(geometry, Math.max(0, fraction - segmentFraction));
  const from = fraction > 0 && previous ? previous : point;
  const to = fraction < 1 && next ? next : point;
  if (!from || !to) return 0;
  const dx = to[0] - from[0], dy = to[1] - from[1];
  if (dx === 0 && dy === 0) return 0;
  return (Math.atan2(-dy, dx) * 180 / Math.PI + 360) % 360;
}
function smoothTruckHeading(current: number, target: number) {
  const shortestTurn = (target - current + 540) % 360 - 180;
  return (current + shortestTurn * .16 + 360) % 360;
}
function weatherIcon(code: number) { return code === 0 ? '☀️' : code < 4 ? '⛅' : code < 50 ? '🌫️' : code < 70 ? '🌦️' : code < 80 ? '🌧️' : '⛈️'; }
function weatherName(code: number) { return code === 0 ? 'Clear' : code < 4 ? 'Partly cloudy' : code < 50 ? 'Foggy' : code < 70 ? 'Showers' : code < 80 ? 'Rain' : 'Storms'; }
function numeric(value: unknown) { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : undefined; }
function fallbackMetrics(trip: Trip): RouteMetrics {
  const routePoints = locations(trip);
  if (!routePoints) return { distanceKm: 0, durationMinutes: 0, isEstimate: true };
  const [[lon1, lat1], [lon2, lat2]] = routePoints, radians = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * radians / 2) ** 2 + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin((lon2 - lon1) * radians / 2) ** 2;
  const distanceKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 1.18;
  return { distanceKm, durationMinutes: distanceKm / 72 * 60, isEstimate: true };
}
function serviceMetrics(attributes: RouteAttributes | undefined, fallback: RouteMetrics, totalDistance?: number, totalDuration?: number): RouteMetrics {
  const distanceKm = numeric(attributes?.Total_Kilometers) ?? numeric(attributes?.totalKilometers) ?? (numeric(totalDistance) ? totalDistance! / 1000 : undefined);
  const durationMinutes = numeric(attributes?.Total_TravelTime) ?? numeric(attributes?.totalTravelTime) ?? numeric(totalDuration);
  return distanceKm && durationMinutes ? { distanceKm, durationMinutes, isEstimate: false } : fallback;
}

export function RouteGuideMap({ onRouteDetailsChange, onRouteSelectorChange, selectedRouteId, selectedTrip, trips }: { onRouteDetailsChange?: (details: SelectedRouteDetails) => void; onRouteSelectorChange?: (state: RouteSelectorState) => void; selectedRouteId?: string; selectedTrip?: Trip; trips: Trip[] }) {
  const mapCardRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<ArcGisMapElement>();
  const routeLayerRef = useRef<ArcGisRouteLayer>();
  const routeLayerLoadErrorRef = useRef<unknown>();
  const endpointLayerRef = useRef<ArcGisGraphicsLayer>();
  const selectedRouteLayerRef = useRef<ArcGisGraphicsLayer>();
  const alternativesLayerRef = useRef<ArcGisGraphicsLayer>();
  const barriersLayerRef = useRef<ArcGisGraphicsLayer>();
  const weatherLayerRef = useRef<ArcGisGraphicsLayer>();
  const truckLayerRef = useRef<ArcGisGraphicsLayer>();
  const truckAnimationRef = useRef<number>();
  const truckTrackingAtRef = useRef(0);
  const modulesRef = useRef<ArcGisModules>();
  const locatorRef = useRef<Locator>();
  const StopRef = useRef<ArcGisConstructor>();
  const tokenRef = useRef<string>();
  const selectedTripRef = useRef(selectedTrip);
  const optionsRef = useRef<RouteOption[]>([]);
  const activeOptionRef = useRef('primary');
  const weatherRef = useRef<WeatherSample[]>([]);
  const weatherByRouteRef = useRef<Record<string, WeatherSample[]>>({});
  const placeNameCacheRef = useRef<Map<string, Promise<{ city: string; detail: string }>>>(new Map());
  const arcGisGeocoderUnavailableRef = useRef(false);
  const primaryBarrierCountRef = useRef(0);
  const initialExtentRef = useRef<unknown>();
  const requestRef = useRef(0);
  const [status, setStatus] = useState('Loading ArcGIS map…');
  const [options, setOptions] = useState<RouteOption[]>([]);
  const [activeOption, setActiveOption] = useState('primary');
  const [truckRouteReady, setTruckRouteReady] = useState(false);
  const [barrierStatus, setBarrierStatus] = useState('Select a route to assess route barriers.');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [weather, setWeather] = useState<WeatherSample[]>([]);

  function emitRouteDetails(trip: Trip, option: RouteOption, routeWeather = weatherByRouteRef.current[option.id] ?? weatherRef.current) {
    onRouteDetailsChange?.({
      tripId: trip.tripId, origin: trip.origin, destination: trip.destination, routeId: option.id, routeName: option.name,
      distanceKm: option.distanceKm, durationMinutes: option.durationMinutes, isEstimate: option.isEstimate,
      primaryBarrierCount: primaryBarrierCountRef.current, weather: routeWeather.map(({ code: _code, ...sample }) => sample),
      advisorRoutes: optionsRef.current.map((candidate) => ({
        routeId: candidate.id, routeName: candidate.name, distanceKm: candidate.distanceKm, durationMinutes: candidate.durationMinutes, isEstimate: candidate.isEstimate,
        barrierCount: candidate.id === 'primary' ? primaryBarrierCountRef.current : 0,
        weather: (weatherByRouteRef.current[candidate.id] ?? []).map(({ code: _code, ...sample }) => sample),
      })),
    });
  }
  function emitRouteSelector(routeOptions = optionsRef.current, activeRouteId = activeOptionRef.current) {
    onRouteSelectorChange?.({ activeRouteId, options: routeOptions.map(({ id, name }) => ({ id, name })) });
  }

  function stopTruckAnimation() {
    if (truckAnimationRef.current !== undefined) window.cancelAnimationFrame(truckAnimationRef.current);
    truckAnimationRef.current = undefined;
    truckTrackingAtRef.current = 0;
    truckLayerRef.current?.removeAll();
  }
  function trackMovingTruck(point: unknown, now: number, initial = false) {
    const view = mapRef.current?.view;
    if (!view || (!initial && now - truckTrackingAtRef.current < 800)) return;
    truckTrackingAtRef.current = now;
    // Keep the vehicle readable during the simulated journey without issuing a
    // camera update every animation frame.
    void Promise.resolve(view.goTo({ target: point, zoom: Math.max(view.zoom, TRUCK_TRACKING_ZOOM) }, { duration: initial ? 350 : 600 }));
  }
  function startTruckAnimation(option: RouteOption, trip: Trip) {
    const layer = truckLayerRef.current, modules = modulesRef.current;
    if (!layer || !modules || !option.geometry.paths[0]?.length) return;
    stopTruckAnimation();
    const startedAt = performance.now(), tripDurationMs = 60000;
    let truckGraphic: ArcGisGraphic | undefined;
    let truckSymbol: ArcGisPictureMarkerSymbol | undefined;
    let displayedHeading: number | undefined;
    const animate = (now: number) => {
      const elapsed = Math.min(now - startedAt, tripDurationMs);
      const fraction = elapsed / tripDurationMs, point = pointAt(option.geometry, fraction);
      if (point) {
        const targetHeading = truckHeadingAngle(option.geometry, fraction);
        displayedHeading = displayedHeading === undefined ? targetHeading : smoothTruckHeading(displayedHeading, targetHeading);
        const geometry = new modules.Point({ x: point[0], y: point[1], spatialReference: option.geometry.spatialReference });
        if (!truckGraphic) {
          truckSymbol = new modules.PictureMarkerSymbol({ url: TRUCK_ICON_URL, angle: displayedHeading, width: 32, height: 32, yoffset: 12 }) as ArcGisPictureMarkerSymbol;
          truckGraphic = new modules.Graphic({
            geometry,
            popupTemplate: { title: 'Active truck · ' + option.name, content: trip.origin + ' → ' + trip.destination + ' · en route' },
            symbol: truckSymbol,
          }) as ArcGisGraphic;
          layer.addMany([truckGraphic]);
          trackMovingTruck(geometry, now, true);
        } else {
          truckGraphic.geometry = geometry;
          if (truckSymbol) truckSymbol.angle = displayedHeading;
          if (elapsed === tripDurationMs) truckGraphic.popupTemplate = { title: 'Active truck · ' + option.name, content: trip.destination + ' · arrived' };
          else trackMovingTruck(geometry, now);
        }
      }
      truckAnimationRef.current = elapsed < tripDurationMs ? window.requestAnimationFrame(animate) : undefined;
    };
    animate(startedAt);
  }

  function focus(geometry: RouteGeometry) {
    const view = mapRef.current?.view;
    if (!view) return;
    view.padding = { ...view.padding, bottom: Math.max(view.padding?.bottom ?? 0, 42), left: Math.max(view.padding?.left ?? 0, 52), right: Math.max(view.padding?.right ?? 0, 52), top: Math.max(view.padding?.top ?? 0, 42) };
    void Promise.resolve(view.goTo(geometry, { duration: 650 }));
  }
  function addEndpointGuide(trip: Trip) {
    const layer = endpointLayerRef.current, modules = modulesRef.current, routePoints = locations(trip);
    if (!layer || !modules || !routePoints) return;
    const [origin, destination] = routePoints;
    layer.removeAll();
    layer.addMany([
      new modules.Graphic({ geometry: new modules.Polyline({ paths: [[origin, destination]], spatialReference: { wkid: 4326 } }), symbol: new modules.SimpleLineSymbol({ color: '#c74634', style: 'short-dot', width: 2 }) }),
      new modules.Graphic({ geometry: new modules.Point({ longitude: origin[0], latitude: origin[1] }), popupTemplate: { title: `Trip #${trip.tripId} origin`, content: trip.origin }, symbol: new modules.SimpleMarkerSymbol({ color: '#4d7d37', outline: { color: '#fff', width: 2 }, size: 14, style: 'square' }) }),
      new modules.Graphic({ geometry: new modules.Point({ longitude: destination[0], latitude: destination[1] }), popupTemplate: { title: `Trip #${trip.tripId} destination`, content: trip.destination }, symbol: new modules.SimpleMarkerSymbol({ color: '#c74634', outline: { color: '#fff', width: 2 }, size: 14, style: 'circle' }) }),
    ]);
  }
  function showPrimaryRoute(geometry: RouteGeometry) {
    const layer = selectedRouteLayerRef.current, modules = modulesRef.current;
    if (!layer || !modules) return;
    layer.removeAll();
    layer.addMany([new modules.Graphic({ geometry: new modules.Polyline(geometry), popupTemplate: { title: 'Primary route', content: 'Selected dispatch route.' }, symbol: new modules.SimpleLineSymbol({ color: '#c74634', width: 6 }) })]);
  }
  function makeBarrierFeatures(geometry: RouteGeometry, trip: Trip): BarrierFeature[] {
    if (!trip.alert) return [];
    const count = trip.tripId === 'FF1048' ? 3 : trip.tripId === 'FF1023' ? 2 : 1;
    const offset = geometry.spatialReference?.isWebMercator || geometry.spatialReference?.wkid === 102100 || geometry.spatialReference?.wkid === 3857 ? 450 : .004;
    const barriers: BarrierFeature[] = [];
    for (let index = 0; index < count; index += 1) {
      const fraction = [0.29, 0.56, 0.79][index] ?? .5;
      const before = pointAt(geometry, Math.max(0, fraction - .012)), at = pointAt(geometry, fraction), after = pointAt(geometry, Math.min(1, fraction + .012));
      if (!before || !at || !after) continue;
      const dx = after[0] - before[0], dy = after[1] - before[1], length = Math.hypot(dx, dy) || 1;
      barriers.push({ attributes: { Name: `Temporary route restriction ${index + 1}`, ObjectID: index + 1 }, geometry: { type: 'polyline', paths: [[[at[0] - (-dy / length) * offset, at[1] - (dx / length) * offset], [at[0] + (-dy / length) * offset, at[1] + (dx / length) * offset]]], spatialReference: geometry.spatialReference } });
    }
    return barriers;
  }
  function plotBarriers(geometry: RouteGeometry, trip: Trip, routeName = 'selected route', updatePrimaryBarrierCount = true) {
    const layer = barriersLayerRef.current, modules = modulesRef.current;
    if (!layer || !modules) return [];
    const barriers = makeBarrierFeatures(geometry, trip);
    if (updatePrimaryBarrierCount) primaryBarrierCountRef.current = barriers.length;
    layer.removeAll();
    layer.addMany(barriers.flatMap((barrier, index) => {
      const [start, end] = barrier.geometry.paths[0] ?? [];
      if (!start || !end) return [];
      const roadwork = index % 2 === 0;
      return [
        new modules.Graphic({ attributes: barrier.attributes, geometry: new modules.Polyline(barrier.geometry), popupTemplate: { title: '{Name}', content: 'Temporary operational restriction. Suggested alternatives avoid this constraint.' }, symbol: new modules.SimpleLineSymbol({ color: '#b33124', style: 'dash', width: 5 }) }),
        new modules.Graphic({
          attributes: barrier.attributes,
          geometry: new modules.Point({ x: (start[0] + end[0]) / 2, y: (start[1] + end[1]) / 2, spatialReference: barrier.geometry.spatialReference }),
          popupTemplate: { title: roadwork ? 'Men at work' : 'Broken road', content: roadwork ? 'Roadworks are restricting this selected route.' : 'Damaged road is restricting this selected route.' },
          symbol: new modules.PictureMarkerSymbol({ url: roadwork ? ROADWORK_ICON_URL : BROKEN_ROAD_ICON_URL, width: 34, height: 34, yoffset: 10 }),
        }),
      ];
    }));
    setBarrierStatus(barriers.length ? `${barriers.length} route barrier${barriers.length === 1 ? '' : 's'} plotted on ${routeName}.` : `No route barriers are indicated for ${routeName}.`);
    return barriers;
  }
  function geographic(point: Coordinate, geometry: RouteGeometry) {
    const modules = modulesRef.current, reference = geometry.spatialReference;
    const webMercator = reference?.isWebMercator || reference?.wkid === 102100 || reference?.wkid === 3857;
    if (!webMercator || !modules) return { longitude: point[0], latitude: point[1] };
    const converted = modules.webMercatorUtils.webMercatorToGeographic({ x: point[0], y: point[1], spatialReference: reference });
    return { longitude: converted.x, latitude: converted.y };
  }
  async function placeName(point: { latitude: number; longitude: number }, fallback: { city: string; detail: string }) {
    const locator = locatorRef.current, token = tokenRef.current;
    const cacheKey = `${point.latitude.toFixed(3)},${point.longitude.toFixed(3)}`;
    const cached = placeNameCacheRef.current.get(cacheKey);
    if (cached) return cached;
    const lookup = (async () => {
      if (locator && token && !arcGisGeocoderUnavailableRef.current) {
        try {
          const result = await locator.locationToAddress(GEOCODER_URL, { location: point, apiKey: token, locationType: 'street' });
          const attributes = result.attributes ?? {};
          return { city: attributes.City || attributes.District || attributes.Neighborhood || result.address || fallback.city, detail: result.address || attributes.Region || fallback.detail };
        } catch { arcGisGeocoderUnavailableRef.current = true; }
      }
      try {
        const query = new URLSearchParams({ latitude: point.latitude.toFixed(5), longitude: point.longitude.toFixed(5), localityLanguage: 'en' });
        const response = await fetch(`${REVERSE_GEOCODER_URL}?${query}`);
        const result = await response.json() as { city?: string; countryName?: string; locality?: string; principalSubdivision?: string };
        if (!response.ok) throw new Error('Reverse geocoding is unavailable');
        const city = result.city || result.locality || result.principalSubdivision;
        if (!city) return fallback;
        return { city, detail: [result.principalSubdivision, result.countryName].filter(Boolean).join(', ') || fallback.detail };
      } catch { return fallback; }
    })();
    placeNameCacheRef.current.set(cacheKey, lookup);
    return lookup;
  }
  function unavailableRouteWeather(geometry: RouteGeometry, trip: Trip, option: RouteOption): WeatherSample[] {
    const samples = [0, .25, .5, .75, 1].map((fraction) => pointAt(geometry, fraction)).filter((point): point is Coordinate => Boolean(point));
    const points = samples.length ? samples : [undefined];
    return points.map((_point, index) => ({
      code: -1,
      city: index === 0 ? trip.origin : index === points.length - 1 ? trip.destination : `Route waypoint ${index}`,
      detail: `Live weather was unavailable for ${option.name}`,
      icon: '⚠️',
      condition: 'Unavailable',
      temperature: 0,
      wind: 0,
    }));
  }

  function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
      promise.then((value) => { window.clearTimeout(timeout); resolve(value); }, (error) => { window.clearTimeout(timeout); reject(error); });
    });
  }

  async function loadRouteWeather(geometry: RouteGeometry, trip: Trip, option: RouteOption) {
    const samples = [0, .25, .5, .75, 1].map((fraction) => pointAt(geometry, fraction)).filter((point): point is Coordinate => Boolean(point));
    if (!samples.length) throw new Error('Route geometry has no weather sample points');
    const points = samples.map((point) => geographic(point, geometry));
    const query = new URLSearchParams({ latitude: points.map((point) => point.latitude.toFixed(4)).join(','), longitude: points.map((point) => point.longitude.toFixed(4)).join(','), current: 'temperature_2m,weather_code,wind_speed_10m', temperature_unit: 'fahrenheit', wind_speed_unit: 'mph' });
    const fallbacks = points.map((_point, index) => ({ city: index === 0 ? trip.origin : index === points.length - 1 ? trip.destination : `Route waypoint ${index}`, detail: index === 0 ? `${option.name} departure` : index === points.length - 1 ? `${option.name} arrival` : `Along ${option.name}` }));
    const [weatherResponse, places] = await withTimeout(
      Promise.all([fetch(`https://api.open-meteo.com/v1/forecast?${query}`), Promise.all(points.map((point, index) => placeName(point, fallbacks[index])))]),
      12_000,
      'Live route weather lookup',
    );
    if (!weatherResponse.ok) throw new Error('Weather service unavailable');
    const payload = await weatherResponse.json() as { current?: { temperature_2m?: number; weather_code?: number; wind_speed_10m?: number } } | { current?: { temperature_2m?: number; weather_code?: number; wind_speed_10m?: number } }[];
    const results = Array.isArray(payload) ? payload : [payload];
    return {
      points,
      readings: results.map((result, index) => {
        const code = Number(result.current?.weather_code ?? 0);
        return { code, city: places[index]?.city ?? fallbacks[index].city, detail: places[index]?.detail ?? fallbacks[index].detail, icon: weatherIcon(code), condition: weatherName(code), temperature: Number(result.current?.temperature_2m ?? 0), wind: Number(result.current?.wind_speed_10m ?? 0) };
      }),
    };
  }
  async function plotWeather(geometry: RouteGeometry, requestId: number, trip: Trip, option: RouteOption) {
    const layer = weatherLayerRef.current, modules = modulesRef.current;
    if (!layer || !modules) return;
    weatherRef.current = []; weatherByRouteRef.current[option.id] = []; setWeather([]); emitRouteDetails(trip, option, []);
    try {
      const { points, readings } = await loadRouteWeather(geometry, trip, option);
      if (requestId !== requestRef.current) return;
      layer.removeAll();
      layer.addMany(readings.map((reading, index) => {
        const color = reading.code < 0 ? '#718099' : reading.code >= 61 ? '#b33124' : reading.code >= 45 ? '#a75f00' : '#4d7d37', point = points[index];
        return new modules.Graphic({ geometry: new modules.Point({ longitude: point.longitude, latitude: point.latitude }), popupTemplate: { title: reading.city, content: `${reading.condition} · ${reading.temperature.toFixed(0)}°F · wind ${reading.wind.toFixed(0)} mph` }, symbol: new modules.SimpleMarkerSymbol({ color, outline: { color: '#fff', width: 2 }, size: 11, style: 'diamond' }) });
      }));
      weatherRef.current = readings; weatherByRouteRef.current[option.id] = readings; setWeather(readings); emitRouteDetails(trip, option, readings);
    } catch {
      if (requestId !== requestRef.current) return;
      const readings = unavailableRouteWeather(geometry, trip, option);
      weatherRef.current = readings; weatherByRouteRef.current[option.id] = readings; setWeather(readings); emitRouteDetails(trip, option, readings);
    }
  }
  async function collectAdvisorWeather(optionsToSample: RouteOption[], trip: Trip) {
    await Promise.all(optionsToSample.map(async (option) => {
      try {
        const { readings } = await loadRouteWeather(option.geometry, trip, option);
        if (selectedTripRef.current?.tripId !== trip.tripId) return;
        weatherByRouteRef.current[option.id] = readings;
        const active = optionsRef.current.find((candidate) => candidate.id === activeOptionRef.current) ?? optionsRef.current[0];
        if (active) emitRouteDetails(trip, active, weatherByRouteRef.current[active.id] ?? []);
      } catch {
        if (selectedTripRef.current?.tripId === trip.tripId) {
          weatherByRouteRef.current[option.id] = unavailableRouteWeather(option.geometry, trip, option);
          const active = optionsRef.current.find((candidate) => candidate.id === activeOptionRef.current) ?? optionsRef.current[0];
          if (active) emitRouteDetails(trip, active, weatherByRouteRef.current[active.id] ?? []);
        }
      }
    }));
  }
  async function solveRoadRoute(stops: Coordinate[], spatialReference: SpatialReference | undefined, barriers: BarrierFeature[], token: string) {
    const spatial = spatialReference?.toJSON?.() ?? spatialReference;
    const body = new URLSearchParams({ f: 'json', token, returnRoutes: 'true', returnDirections: 'false', outputLines: 'esriNAOutputLineTrueShape', stops: JSON.stringify({ features: stops.map(([x, y]) => ({ geometry: { x, y, spatialReference: spatial } })), spatialReference: spatial }) });
    if (spatialReference?.wkid) body.set('outSR', String(spatialReference.wkid));
    if (barriers.length) body.set('polylineBarriers', JSON.stringify({
      geometryType: 'esriGeometryPolyline',
      features: barriers.map((barrier) => ({
        attributes: barrier.attributes,
        geometry: { type: 'polyline', paths: barrier.geometry.paths, spatialReference: spatial },
      })),
      spatialReference: spatial,
    }));
    const response = await fetch(`${ROUTE_SERVICE_URL}/solve`, { body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, method: 'POST' });
    const result = await response.json() as {
      error?: { code?: number; message?: string; details?: string[] };
      messages?: { description?: string }[];
      routes?: { features?: { attributes?: RouteAttributes; geometry?: { paths?: Coordinate[][] } }[]; spatialReference?: SpatialReference };
    };
    const feature = result.routes?.features?.[0], geometry = feature?.geometry;
    if (!response.ok || result.error || !geometry?.paths) {
      const details = [result.error?.message, ...(result.error?.details ?? []), ...(result.messages ?? []).map((message) => message.description)].filter(Boolean).join('; ');
      const failure = new Error(details || `No alternative route returned (HTTP ${response.status})`) as Error & { code?: number };
      failure.code = result.error?.code ?? (!response.ok ? response.status : undefined);
      throw failure;
    }
    return { attributes: feature?.attributes, geometry: { type: 'polyline' as const, paths: geometry.paths, spatialReference: result.routes?.spatialReference ?? spatialReference } };
  }
  function guidedAlternativeGeometry(geometry: RouteGeometry, side: number): RouteGeometry | undefined {
    const before = pointAt(geometry, .44), midpoint = pointAt(geometry, .5), after = pointAt(geometry, .56);
    if (!before || !midpoint || !after) return undefined;
    const dx = after[0] - before[0], dy = after[1] - before[1], length = Math.hypot(dx, dy) || 1;
    const webMercator = geometry.spatialReference?.isWebMercator || geometry.spatialReference?.wkid === 102100 || geometry.spatialReference?.wkid === 3857;
    const offset = webMercator ? Math.min(140000, Math.max(25000, length * 1.25)) : Math.min(1.2, Math.max(.15, length * 1.25));
    const start = pointAt(geometry, 0), end = pointAt(geometry, 1);
    if (!start || !end) return undefined;
    return { type: 'polyline', paths: [[start, [midpoint[0] + (-dy / length) * offset * side, midpoint[1] + (dx / length) * offset * side], end]], spatialReference: geometry.spatialReference };
  }
  function publishAlternatives(primary: RouteOption, alternatives: RouteOption[], trip: Trip, requestId: number) {
    const layer = alternativesLayerRef.current, modules = modulesRef.current;
    if (!layer || !modules) return;
    layer.removeAll();
    layer.addMany(alternatives.map((option) => new modules.Graphic({ attributes: { routeId: option.id }, geometry: new modules.Polyline(option.geometry), popupTemplate: { title: option.name, content: 'Barrier-aware alternate route.' }, symbol: new modules.SimpleLineSymbol({ color: option.color, style: 'short-dot', width: 4 }) })));
    const nextOptions = [primary, ...alternatives]; optionsRef.current = nextOptions; setOptions(nextOptions);
    const active = nextOptions.find((option) => option.id === activeOptionRef.current) ?? primary;
    emitRouteSelector(nextOptions, active.id);
    focus(active.geometry);
    emitRouteDetails(trip, active);
    void collectAdvisorWeather(alternatives, trip);
  }
  async function calculateAlternatives(primary: RouteOption, barriers: BarrierFeature[], requestId: number, trip: Trip) {
    const token = tokenRef.current, layer = alternativesLayerRef.current, modules = modulesRef.current, path = primary.geometry.paths[0];
    if (!layer || !modules || !path?.length) return;
    const variants = [{ color: '#a75f00', fraction: .34, name: 'Alternative 1', side: 1 }, { color: '#7355a6', fraction: .68, name: 'Alternative 2', side: -1 }];
    const useGuidedAlternatives = () => {
      if (requestId !== requestRef.current) return;
      const alternatives = variants.flatMap((variant, index) => {
        const geometry = guidedAlternativeGeometry(primary.geometry, variant.side);
        return geometry ? [{ color: variant.color, geometry, id: `alternative-${index + 1}`, name: variant.name, distanceKm: primary.distanceKm * (1.09 + index * .04), durationMinutes: primary.durationMinutes * (1.1 + index * .05), isEstimate: true } as RouteOption] : [];
      });
      publishAlternatives(primary, alternatives, trip, requestId);
    };
    if (!token) { useGuidedAlternatives(); return; }
    try {
      const alternatives = await Promise.all(variants.map(async (variant, index) => {
        const before = pointAt(primary.geometry, variant.fraction - .012), at = pointAt(primary.geometry, variant.fraction), after = pointAt(primary.geometry, variant.fraction + .012);
        const origin = path[0], destination = path[path.length - 1];
        if (!before || !at || !after) throw new Error('Route geometry is incomplete');
        const dx = after[0] - before[0], dy = after[1] - before[1], length = Math.hypot(dx, dy) || 1;
        const offset = primary.geometry.spatialReference?.isWebMercator || primary.geometry.spatialReference?.wkid === 102100 || primary.geometry.spatialReference?.wkid === 3857 ? 1600 : .016;
        const via: Coordinate = [at[0] + (-dy / length) * offset * variant.side, at[1] + (dx / length) * offset * variant.side];
        const solution = await solveRoadRoute([origin, via, destination], primary.geometry.spatialReference, barriers, token);
        return { color: variant.color, geometry: solution.geometry, id: `alternative-${index + 1}`, name: variant.name, ...serviceMetrics(solution.attributes, fallbackMetrics(trip)) } as RouteOption;
      }));
      if (requestId !== requestRef.current) return;
      publishAlternatives(primary, alternatives, trip, requestId);
    } catch (error) {
      if (requestId !== requestRef.current) return;
      useGuidedAlternatives();
      setStatus(`ArcGIS alternative route request ${routeServiceFailure(error)}; displaying estimated alternatives.`);
    }
  }
  function selectRoute(id: string) {
    const option = optionsRef.current.find((candidate) => candidate.id === id), trip = selectedTripRef.current, layer = selectedRouteLayerRef.current, modules = modulesRef.current;
    if (!option || !trip || !layer || !modules) return;
    const requestId = ++requestRef.current;
    layer.removeAll();
    if (id === 'primary') { showPrimaryRoute(option.geometry); plotBarriers(option.geometry, trip, option.name); }
    else {
      layer.addMany([new modules.Graphic({ geometry: new modules.Polyline(option.geometry), popupTemplate: { title: option.name, content: 'Selected barrier-aware alternative route.' }, symbol: new modules.SimpleLineSymbol({ color: option.color, width: 6 }) })]);
      plotBarriers(option.geometry, trip, option.name, false);
    }
    activeOptionRef.current = id; setActiveOption(id); emitRouteSelector(optionsRef.current, id); focus(option.geometry); void plotWeather(option.geometry, requestId, trip, option);
  }
  async function refreshRoute(trip: Trip | undefined) {
    const routeLayer = routeLayerRef.current, Stop = StopRef.current, view = mapRef.current?.view;
    if (!trip || !view) return;
    const guide = guideGeometry(trip); if (!guide) return;
    const requestId = ++requestRef.current, fallback = fallbackMetrics(trip);
    stopTruckAnimation();
    setTruckRouteReady(false);
    addEndpointGuide(trip); selectedRouteLayerRef.current?.removeAll(); alternativesLayerRef.current?.removeAll(); barriersLayerRef.current?.removeAll(); weatherLayerRef.current?.removeAll();
    weatherRef.current = []; weatherByRouteRef.current = {}; primaryBarrierCountRef.current = 0; setWeather([]); activeOptionRef.current = 'primary'; setActiveOption('primary');
    const primaryGuide: RouteOption = { color: '#c74634', geometry: guide, id: 'primary', name: 'Primary route', ...fallback };
    optionsRef.current = [primaryGuide]; setOptions([primaryGuide]);
    emitRouteSelector([primaryGuide], primaryGuide.id);
    const token = tokenRef.current;
    if (!token || !routeLayer || !Stop) {
      const barriers = plotBarriers(guide, trip); showPrimaryRoute(guide); focus(guide);
      const reason = !token ? 'ArcGIS API key missing' : routeLayerLoadErrorRef.current ? routeServiceFailure(routeLayerLoadErrorRef.current) : 'ArcGIS route layer unavailable';
      setStatus(`${trip.origin} → ${trip.destination} route guidance ready (${reason}; using estimates)`);
      void plotWeather(guide, requestId, trip, primaryGuide); void calculateAlternatives(primaryGuide, barriers, requestId, trip); return;
    }
    const routePoints = locations(trip)!;
    routeLayer.stops.removeAll();
    routeLayer.stops.addMany([new Stop({ name: trip.origin, geometry: { type: 'point', longitude: routePoints[0][0], latitude: routePoints[0][1] } }), new Stop({ name: trip.destination, geometry: { type: 'point', longitude: routePoints[1][0], latitude: routePoints[1][1] } })]);
    setStatus(`Routing ${trip.origin} → ${trip.destination}…`);
    try {
      const result = await routeLayer.solve({ apiKey: token });
      if (requestId !== requestRef.current) return;
      routeLayer.update(result);
      const routeInfo = routeLayer.routeInfo, geometry = routeInfo?.geometry; if (!geometry) throw new Error('Route geometry is unavailable');
      const primary: RouteOption = { color: '#c74634', geometry, id: 'primary', name: 'Primary route', ...serviceMetrics(routeInfo?.attributes, fallback, routeInfo?.totalDistance, routeInfo?.totalDuration) };
      optionsRef.current = [primary]; setOptions([primary]); setTruckRouteReady(true); focus(geometry);
      showPrimaryRoute(geometry);
      emitRouteSelector([primary], primary.id);
      const barriers = plotBarriers(geometry, trip);
      setStatus(`${trip.origin} → ${trip.destination} route ready`);
      void plotWeather(geometry, requestId, trip, primary); void calculateAlternatives(primary, barriers, requestId, trip);
    } catch (error) {
      if (requestId !== requestRef.current) return;
      const barriers = plotBarriers(guide, trip); showPrimaryRoute(guide); focus(guide); setStatus(`${trip.origin} → ${trip.destination} route guidance ready (${routeServiceFailure(error)}; using estimates)`); void plotWeather(guide, requestId, trip, primaryGuide); void calculateAlternatives(primaryGuide, barriers, requestId, trip);
    }
  }

  useEffect(() => { selectedTripRef.current = selectedTrip; void refreshRoute(selectedTrip); }, [selectedTrip]);
  useEffect(() => {
    const option = options.find((candidate) => candidate.id === activeOption) ?? options[0];
    if (truckRouteReady && option && selectedTrip) startTruckAnimation(option, selectedTrip);
    else stopTruckAnimation();
    return stopTruckAnimation;
  }, [activeOption, options, selectedTrip, truckRouteReady]);
  useEffect(() => { if (selectedRouteId && selectedRouteId !== activeOptionRef.current && optionsRef.current.some((option) => option.id === selectedRouteId)) selectRoute(selectedRouteId); }, [selectedRouteId]);
  useEffect(() => {
    const updateFullscreenState = () => {
      setIsFullscreen(document.fullscreenElement === mapCardRef.current);
      window.setTimeout(recenter, 100);
    };
    document.addEventListener('fullscreenchange', updateFullscreenState);
    return () => document.removeEventListener('fullscreenchange', updateFullscreenState);
  }, []);
  useEffect(() => {
    let cancelled = false; const layers: ArcGisLayer[] = []; const host = hostRef.current;
    async function initialise() {
      if (!host) return;
      try {
        await waitForArcGisMapElement();
        if (cancelled) return;
        const arcgis = runtime(); if (!arcgis) throw new Error('ArcGIS Maps SDK did not load');
        const token = import.meta.env.VITE_ARCGIS_TOKEN ?? import.meta.env.VITE_ARCGIS_API_KEY;
        const config = await arcgis.import('@arcgis/core/config.js') as { apiKey?: string; apiKeys: { scopes: unknown[] } };
        if (cancelled) return;
        if (token) {
          config.apiKey = token;
          config.apiKeys.scopes = [{ token, urls: [GEOCODER_URL, ROUTE_SERVICE_URL] }];
        }
        const map = document.createElement('arcgis-map') as ArcGisMapElement;
        map.className = 'fleetflow-arcgis-map'; map.setAttribute('aria-label', 'Interactive FleetFlow route map powered by ArcGIS'); map.setAttribute('basemap', CONTROL_PANEL_BASEMAP);
        host.replaceChildren(map); mapRef.current = map;
        await withTimeout(map.viewOnReady(), 20_000, 'The ArcGIS map view');
        const [RouteLayer, GraphicsLayer, Graphic, Point, Polyline, PictureMarkerSymbol, SimpleLineSymbol, SimpleMarkerSymbol, Stop, webMercatorUtils, locator] = await Promise.all([
          arcgis.import('@arcgis/core/layers/RouteLayer.js'), arcgis.import('@arcgis/core/layers/GraphicsLayer.js'), arcgis.import('@arcgis/core/Graphic.js'), arcgis.import('@arcgis/core/geometry/Point.js'), arcgis.import('@arcgis/core/geometry/Polyline.js'), arcgis.import('@arcgis/core/symbols/PictureMarkerSymbol.js'), arcgis.import('@arcgis/core/symbols/SimpleLineSymbol.js'), arcgis.import('@arcgis/core/symbols/SimpleMarkerSymbol.js'), arcgis.import('@arcgis/core/rest/support/Stop.js'), arcgis.import('@arcgis/core/geometry/support/webMercatorUtils.js'), arcgis.import('@arcgis/core/rest/locator.js'),
        ]);
        if (cancelled) return;
        StopRef.current = Stop as ArcGisConstructor; tokenRef.current = token; locatorRef.current = locator as Locator;
        modulesRef.current = { Graphic: Graphic as ArcGisConstructor, Point: Point as ArcGisConstructor, Polyline: Polyline as ArcGisConstructor, PictureMarkerSymbol: PictureMarkerSymbol as ArcGisConstructor, SimpleLineSymbol: SimpleLineSymbol as ArcGisConstructor, SimpleMarkerSymbol: SimpleMarkerSymbol as ArcGisConstructor, webMercatorUtils: webMercatorUtils as ArcGisModules['webMercatorUtils'] };
        const makeLayer = (title: string) => { const layer = new (GraphicsLayer as ArcGisConstructor)({ listMode: 'hide', title }) as ArcGisGraphicsLayer; map.map.add(layer); layers.push(layer); return layer; };
        endpointLayerRef.current = makeLayer('Selected dispatch endpoints'); selectedRouteLayerRef.current = makeLayer('Selected alternative route'); alternativesLayerRef.current = makeLayer('Alternative routes'); barriersLayerRef.current = makeLayer('Route barriers'); weatherLayerRef.current = makeLayer('Route weather samples'); truckLayerRef.current = makeLayer('Active truck movement');
        try {
          const routeLayer = new (RouteLayer as ArcGisConstructor)({ portalItem: { id: ROUTE_LAYER_ID } }) as ArcGisRouteLayer;
          await routeLayer.load?.(); if (cancelled) return;
          // RouteLayer is used to obtain ArcGIS's live geometry and metrics.  Keep its
          // own rendered primary line hidden: it is added above the FleetFlow graphics
          // layers by the SDK and would otherwise cover an active alternative route.
          // The selectedRouteLayer below renders Primary and both alternatives instead.
          routeLayer.visible = false;
          map.map.add(routeLayer); layers.push(routeLayer); routeLayerRef.current = routeLayer;
          initialExtentRef.current = routeLayer.routeInfo?.geometry;
        } catch (error) {
          // Keep the map usable, but retain the reason so estimate mode is visible.
          routeLayerLoadErrorRef.current = error;
          routeLayerRef.current = undefined;
        }
        await refreshRoute(selectedTripRef.current);
        if (!selectedTripRef.current) setStatus(routeLayerRef.current ? (token ? 'Live route services connected' : 'Interactive map · add ArcGIS token') : routeLayerLoadErrorRef.current ? `ArcGIS route layer unavailable (${routeServiceFailure(routeLayerLoadErrorRef.current)}); routes will be estimates` : 'Interactive map ready · route-service estimate mode');
      } catch (error) {
        if (!cancelled) setStatus(error instanceof Error ? error.message : 'Map services are unavailable.');
      }
    }
    void initialise();
    return () => { cancelled = true; requestRef.current += 1; stopTruckAnimation(); layers.forEach((layer) => mapRef.current?.map.remove(layer)); routeLayerRef.current = undefined; endpointLayerRef.current = undefined; selectedRouteLayerRef.current = undefined; alternativesLayerRef.current = undefined; barriersLayerRef.current = undefined; weatherLayerRef.current = undefined; truckLayerRef.current = undefined; modulesRef.current = undefined; locatorRef.current = undefined; StopRef.current = undefined; tokenRef.current = undefined; if (host) host.replaceChildren(); };
  }, [trips]);

  function zoomBy(amount: number) { const view = mapRef.current?.view; if (view) view.zoom = Math.max(2, Math.min(20, view.zoom + amount)); }
  function recenter() { const active = optionsRef.current.find((option) => option.id === activeOption); if (active) focus(active.geometry); else if (initialExtentRef.current) void Promise.resolve(mapRef.current?.view.goTo(initialExtentRef.current, { duration: 650 })); }
  async function toggleFullscreen() {
    const mapCard = mapCardRef.current;
    if (!mapCard) return;
    try {
      if (document.fullscreenElement === mapCard) await document.exitFullscreen();
      else await mapCard.requestFullscreen();
    } catch { setStatus('Fullscreen mode is unavailable in this browser.'); }
  }

  return <div className="map-card" ref={mapCardRef}>
    <div className="arcgis-map-host" ref={hostRef} />
    <div className="map-controls" aria-label="Map controls"><button type="button" onClick={() => zoomBy(1)} aria-label="Zoom in">＋</button><button type="button" onClick={() => zoomBy(-1)} aria-label="Zoom out">−</button></div>
    <div className="map-legend" aria-label="Trip map legend"><span><i className="legend-dot blue-dot" /> Active trips</span><span><i className="legend-dot orange-dot" /> At risk</span><span><i className="legend-dot teal-dot" /> On time</span><label><i className="map-status-dot" /> {status}</label></div>
    <button className="map-fullscreen-button" type="button" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? 'Exit fullscreen map' : 'Show fullscreen map'} title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'}>{isFullscreen ? '⊡' : '⛶'}</button>
    <button className="recenter" type="button" onClick={recenter}>◎ &nbsp; Re-center</button>
  </div>;
}
