'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import 'leaflet/dist/leaflet.css';
import type { LayerGroup, Map as LeafletMap } from 'leaflet';
import { DeliveryZone, LongDistanceCircle, MANAGE_SERVICE_AREAS, ZoneFeeEstimate, ZoneOutline, getLongDistanceCircle, listDeliveryZones, listZoneFeeEstimates, listZoneOutlines, saveZoneOutline, zoneErrorMessage } from '../../../../lib/api/admin-delivery-zones';
import { ServiceArea, listServiceAreas } from '../../../../lib/api/admin-service-areas';
import { useAdminPermission } from '../../../../lib/auth/use-admin-permission';
import { useLang } from '../../../../lib/ui/lang';
import { formatMinor } from '../../../../lib/money';
import { LatLng, pointInPolygon, polygonsOverlap, round6, selfCrosses } from '../../../../lib/zones/outline';

/**
 * Owner request 2026-12-06 (zones map, parts 1 + 2): one map with every service area (centre + radius), its hub (point + free
 * radius), every village centre point and each delivery zone's drawn outline. An admin draws a zone by clicking along the streets.
 * Outlines are GUIDANCE ONLY: fees, serviceability and which zone an address belongs to do not change.
 * Owner 2026-12-06: a second circle round each hub shows where the cheaper long-distance rate starts (PD-026), drawn as the straight-line
 * radius = "full rate up to" ÷ 1.3, the same road allowance pricing uses; hidden while the long-distance rate is not set.
 */

const COLORS = ['#e0650a', '#2563eb', '#16a34a', '#9333ea', '#dc2626', '#0891b2', '#ca8a04', '#db2777', '#4f46e5', '#65a30d'];
const HUB = '#111827';
const AREA = '#e0650a';
const FAR = '#7c3aed';

type Group = { key: string; serviceAreaId: string; zoneName: string; zoneNameAr: string; color: string; villages: DeliveryZone[]; isActive: boolean };
type Layers = { areas: boolean; hubs: boolean; farRate: boolean; villages: boolean; outlines: boolean };

const keyOf = (o: { serviceAreaId: string; zoneName: string; zoneNameAr: string }) => JSON.stringify([o.serviceAreaId, o.zoneName, o.zoneNameAr]);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export default function DeliveryZonesMapPage() {
  const { t, locale } = useLang();
  const canManage = useAdminPermission(MANAGE_SERVICE_AREAS) === true;
  const [zones, setZones] = useState<DeliveryZone[]>([]);
  const [areas, setAreas] = useState<ServiceArea[]>([]);
  const [outlines, setOutlines] = useState<Map<string, LatLng[]>>(new Map());
  const [estimates, setEstimates] = useState<Map<string, ZoneFeeEstimate>>(new Map());
  const [longCircle, setLongCircle] = useState<LongDistanceCircle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [layers, setLayers] = useState<Layers>({ areas: true, hubs: true, farRate: true, villages: true, outlines: true });
  const [editing, setEditing] = useState<{ key: string; points: LatLng[]; dirty: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const box = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const drawn = useRef<LayerGroup | null>(null);
  const L = useRef<typeof import('leaflet') | null>(null);
  const fitted = useRef(false);
  const editingRef = useRef(editing);
  editingRef.current = editing;

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [z, a, o] = await Promise.all([listDeliveryZones(), listServiceAreas(), listZoneOutlines()]);
      setZones(z);
      setAreas(a);
      setOutlines(new Map(o.map((x: ZoneOutline) => [keyOf(x), x.points])));
      // The estimates are extra information: the map still works if they cannot load.
      listZoneFeeEstimates().then((list) => setEstimates(new Map(list.map((x) => [x.zoneId, x])))).catch(() => setEstimates(new Map()));
      getLongDistanceCircle().then(setLongCircle).catch(() => setLongCircle(null));
    } catch (e) {
      setError(zoneErrorMessage(e, t('Could not load the zones map.', 'تعذر تحميل خريطة المناطق.')));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo<Group[]>(() => {
    const byKey = new Map<string, Group>();
    for (const z of zones) {
      if (!z.isSelectable || !z.zoneName || !z.zoneNameAr) continue;
      const key = keyOf({ serviceAreaId: z.serviceAreaId, zoneName: z.zoneName, zoneNameAr: z.zoneNameAr });
      let g = byKey.get(key);
      if (!g) {
        g = { key, serviceAreaId: z.serviceAreaId, zoneName: z.zoneName, zoneNameAr: z.zoneNameAr, color: '', villages: [], isActive: z.parentIsActive };
        byKey.set(key, g);
      }
      g.villages.push(z);
    }
    const list = [...byKey.values()].sort((a, b) => (a.villages[0]?.displayOrder ?? 0) - (b.villages[0]?.displayOrder ?? 0) || a.zoneNameAr.localeCompare(b.zoneNameAr));
    list.forEach((g, i) => { g.color = COLORS[i % COLORS.length]; });
    return list;
  }, [zones]);

  const zoneLabel = (g: Group) => (locale === 'ar' ? g.zoneNameAr : g.zoneName);
  const villageLabel = (v: DeliveryZone) => (locale === 'ar' ? v.nameAr : v.name);
  const egp = (minor: number) => `${formatMinor(minor)} ${t('EGP', 'ج.م')}`;
  // Owner 2026-12-06: hovering a village shows its distance from the hub and the delivery fee for a store at the hub (the real order
  // adds the far-store surcharge of the actual store and the extra-store fee), next to the village's own "fee for this area".
  const villageTooltip = (v: DeliveryZone, zone: string) => {
    const e = estimates.get(v.id);
    const lines = [`<strong>${esc(villageLabel(v))}</strong> — ${esc(zone)}`];
    if (e) {
      lines.push(esc(`${t('From the hub', 'من المقر')}: ${(e.roadMeters / 1000).toFixed(1)} ${t('km (road estimate)', 'كم (تقدير الطريق)')}`));
      lines.push(esc(e.feeMinor != null ? `${t('Delivery fee by distance (store at the hub)', 'رسوم التوصيل حسب المسافة (المتجر عند المقر)')}: ${egp(e.feeMinor)}` : t('Delivery fee: pricing settings not set', 'رسوم التوصيل: إعدادات التسعير غير محددة')));
    }
    lines.push(esc(`${t('Fee for this area', 'رسوم المنطقة')}: ${egp(Number(v.deliveryFeeMinor))}`));
    return lines.join('<br>');
  };
  const shapeOf = (key: string): LatLng[] | undefined => (editing?.key === key ? editing.points : outlines.get(key));

  /** Things worth a look: overlapping zones, villages whose centre is outside their own zone's outline, a border crossing itself. */
  const warnings = useMemo(() => {
    const out: string[] = [];
    const shaped = groups.map((g) => ({ g, s: shapeOf(g.key) })).filter((x): x is { g: Group; s: LatLng[] } => !!x.s && x.s.length >= 3);
    for (let i = 0; i < shaped.length; i++) {
      for (let j = i + 1; j < shaped.length; j++) {
        if (polygonsOverlap(shaped[i].s, shaped[j].s)) out.push(t(`"${zoneLabel(shaped[i].g)}" and "${zoneLabel(shaped[j].g)}" overlap.`, `"${zoneLabel(shaped[i].g)}" و"${zoneLabel(shaped[j].g)}" متداخلتان.`));
      }
    }
    for (const { g, s } of shaped) {
      if (selfCrosses(s)) out.push(t(`The border of "${zoneLabel(g)}" crosses itself.`, `حدود "${zoneLabel(g)}" تتقاطع مع نفسها.`));
      const outside = g.villages.filter((v) => v.isActive && v.representativeLatitude != null && v.representativeLongitude != null && !pointInPolygon([v.representativeLatitude, v.representativeLongitude], s));
      if (outside.length) out.push(t(`"${zoneLabel(g)}": centre point outside the outline — ${outside.map(villageLabel).join(', ')}.`, `"${zoneLabel(g)}": نقطة المركز خارج الحدود — ${outside.map(villageLabel).join('، ')}.`));
    }
    return out;
  }, [groups, outlines, editing, locale]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- map ------------------------------------------------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    void import('leaflet').then((mod) => {
      if (cancelled || !box.current || map.current) return;
      const leaflet = (mod as unknown as { default?: typeof import('leaflet') }).default ?? mod;
      L.current = leaflet;
      const m = leaflet.map(box.current, { center: [30.4167, 31.5667], zoom: 13, doubleClickZoom: false });
      leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(m);
      drawn.current = leaflet.layerGroup().addTo(m);
      m.on('click', (e: { latlng: { lat: number; lng: number } }) => {
        if (!editingRef.current) return;
        const p = round6([e.latlng.lat, e.latlng.lng]);
        setEditing((cur) => (cur ? { ...cur, points: [...cur.points, p], dirty: true } : cur));
      });
      map.current = m;
      setTick((n) => n + 1);
    });
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
    };
  }, []);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const leaflet = L.current;
    const m = map.current;
    const layer = drawn.current;
    if (!leaflet || !m || !layer) return;
    layer.clearLayers();

    if (layers.areas) {
      for (const a of areas) {
        leaflet.circle([a.centerLatitude, a.centerLongitude], { radius: a.radiusMeters, color: AREA, weight: 2, dashArray: '6 6', fillOpacity: 0.03, interactive: false }).addTo(layer);
        leaflet.circleMarker([a.centerLatitude, a.centerLongitude], { radius: 8, color: '#fff', weight: 2, fillColor: AREA, fillOpacity: 1 })
          .bindTooltip(esc(`${t('Service area centre', 'مركز منطقة الخدمة')}: ${locale === 'ar' && a.nameAr ? a.nameAr : a.name} · ${(a.radiusMeters / 1000).toFixed(1)} ${t('km', 'كم')}`))
          .addTo(layer);
      }
    }
    if (layers.hubs) {
      for (const a of areas) {
        if (a.hubLatitude == null || a.hubLongitude == null) continue;
        if (a.hubFreeRadiusMeters) leaflet.circle([a.hubLatitude, a.hubLongitude], { radius: a.hubFreeRadiusMeters, color: HUB, weight: 2, dashArray: '2 6', fillOpacity: 0.04, interactive: false }).addTo(layer);
        leaflet.marker([a.hubLatitude, a.hubLongitude], {
          icon: leaflet.divIcon({ className: '', html: `<div style="width:18px;height:18px;transform:rotate(45deg);background:${HUB};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] }),
        })
          .bindTooltip(esc(`${t('Hub', 'المركز الرئيسي')}: ${locale === 'ar' && a.nameAr ? a.nameAr : a.name}${a.hubFreeRadiusMeters ? ` · ${t('free radius', 'نطاق مجاني')} ${(a.hubFreeRadiusMeters / 1000).toFixed(1)} ${t('km', 'كم')}` : ''}`))
          .addTo(layer);
      }
    }
    if (layers.farRate && longCircle) {
      const km = (m: number) => (m / 1000).toFixed(1);
      const tip = [
        esc(t('Cheaper long-distance rate starts here', 'يبدأ سعر المسافات الطويلة الأقل من هنا')),
        esc(`${km(longCircle.fromRoadMeters)} ${t('km by road', 'كم بالطريق')} ≈ ${km(longCircle.straightRadiusMeters)} ${t('km straight line from the hub', 'كم خط مستقيم من المقر')}`),
        esc(`${t('After it', 'بعدها')}: ${egp(longCircle.pricePer100mMinor)} ${t('per 100 m', 'لكل 100 م')}`),
      ].join('<br>');
      for (const a of areas) {
        if (a.hubLatitude == null || a.hubLongitude == null) continue;
        leaflet.circle([a.hubLatitude, a.hubLongitude], { radius: longCircle.straightRadiusMeters, color: FAR, weight: 2, dashArray: '10 6', fill: false, interactive: !editing })
          .bindTooltip(tip, { sticky: true })
          .addTo(layer);
      }
    }
    if (layers.outlines) {
      for (const g of groups) {
        if (editing?.key === g.key) continue;
        const s = outlines.get(g.key);
        if (!s || s.length < 3) continue;
        const poly = leaflet.polygon(s, { color: g.color, weight: 2, fillOpacity: g.isActive ? 0.15 : 0.05, dashArray: g.isActive ? undefined : '4 4' }).addTo(layer);
        poly.bindTooltip(esc(zoneLabel(g)), { permanent: true, direction: 'center', opacity: 0.85 });
        if (canManage && !editing) poly.on('click', () => startEdit(g));
      }
    }
    if (layers.villages) {
      for (const g of groups) {
        for (const v of g.villages) {
          if (v.representativeLatitude == null || v.representativeLongitude == null) continue;
          leaflet.circleMarker([v.representativeLatitude, v.representativeLongitude], { radius: 5, color: '#fff', weight: 1.5, fillColor: g.color, fillOpacity: v.isActive ? 1 : 0.35, interactive: !editing })
            .bindTooltip(villageTooltip(v, zoneLabel(g)))
            .addTo(layer);
        }
      }
    }
    if (editing) {
      const g = groups.find((x) => x.key === editing.key);
      const color = g?.color ?? AREA;
      const pts = editing.points;
      if (pts.length >= 2) leaflet.polygon(pts, { color, weight: 3, dashArray: '8 6', fillOpacity: 0.12, interactive: false }).addTo(layer);
      const vertexIcon = leaflet.divIcon({ className: '', html: `<div style="width:14px;height:14px;border-radius:50%;background:#fff;border:3px solid ${color};box-shadow:0 1px 3px rgba(0,0,0,.4);cursor:move"></div>`, iconSize: [14, 14], iconAnchor: [7, 7] });
      const midIcon = leaflet.divIcon({ className: '', html: `<div style="width:10px;height:10px;border-radius:50%;background:${color};opacity:.55;border:1px solid #fff;cursor:copy"></div>`, iconSize: [10, 10], iconAnchor: [5, 5] });
      pts.forEach((p, i) => {
        const mk = leaflet.marker(p, { icon: vertexIcon, draggable: true, title: t('Drag to move · right-click to remove', 'اسحب للتحريك · زر الفأرة الأيمن للحذف') }).addTo(layer);
        mk.on('dragend', () => {
          const q = mk.getLatLng();
          setEditing((cur) => (cur ? { ...cur, points: cur.points.map((x, j) => (j === i ? round6([q.lat, q.lng]) : x)), dirty: true } : cur));
        });
        mk.on('contextmenu', () => setEditing((cur) => (cur ? { ...cur, points: cur.points.filter((_, j) => j !== i), dirty: true } : cur)));
      });
      if (pts.length >= 2) {
        pts.forEach((p, i) => {
          if (pts.length < 3 && i === pts.length - 1) return;
          const q = pts[(i + 1) % pts.length];
          const mid: LatLng = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          const mk = leaflet.marker(mid, { icon: midIcon, draggable: true, title: t('Drag to add a corner here', 'اسحب لإضافة ركن هنا') }).addTo(layer);
          const insert = () => {
            const r = mk.getLatLng();
            setEditing((cur) => (cur ? { ...cur, points: [...cur.points.slice(0, i + 1), round6([r.lat, r.lng]), ...cur.points.slice(i + 1)], dirty: true } : cur));
          };
          mk.on('dragend', insert);
          mk.on('click', insert);
        });
      }
    }

    if (!fitted.current && (areas.length || outlines.size)) {
      const pts: LatLng[] = [...[...outlines.values()].flat()];
      for (const a of areas) {
        const dLat = a.radiusMeters / 111_320;
        const dLng = dLat / Math.cos((a.centerLatitude * Math.PI) / 180);
        pts.push([a.centerLatitude - dLat, a.centerLongitude - dLng], [a.centerLatitude + dLat, a.centerLongitude + dLng]);
      }
      if (pts.length) m.fitBounds(leaflet.latLngBounds(pts), { padding: [20, 20] });
      fitted.current = true;
    }
  }, [tick, areas, groups, outlines, layers, editing, locale, canManage, estimates, longCircle]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving with unsaved corners asks first.
  useEffect(() => {
    if (!editing?.dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [editing?.dirty]);

  // ---- actions ---------------------------------------------------------------------------------------------------------------
  function startEdit(g: Group) {
    if (editingRef.current?.dirty && !window.confirm(t('Discard the unsaved outline?', 'تجاهل الحدود غير المحفوظة؟'))) return;
    setMessage(null);
    setEditing({ key: g.key, points: [...(outlines.get(g.key) ?? [])], dirty: false });
    const s = outlines.get(g.key);
    const leaflet = L.current;
    if (leaflet && map.current) {
      const pts: LatLng[] = s?.length ? s : g.villages.filter((v) => v.representativeLatitude != null).map((v) => [v.representativeLatitude!, v.representativeLongitude!]);
      if (pts.length) map.current.fitBounds(leaflet.latLngBounds(pts), { padding: [60, 60], maxZoom: 16 });
    }
  }

  function zoomTo(g: Group) {
    const leaflet = L.current;
    const s = outlines.get(g.key);
    const pts: LatLng[] = s?.length ? s : g.villages.filter((v) => v.representativeLatitude != null).map((v) => [v.representativeLatitude!, v.representativeLongitude!]);
    if (leaflet && map.current && pts.length) map.current.fitBounds(leaflet.latLngBounds(pts), { padding: [60, 60], maxZoom: 16 });
  }

  function cancelEdit() {
    if (editing?.dirty && !window.confirm(t('Discard the unsaved outline?', 'تجاهل الحدود غير المحفوظة؟'))) return;
    setEditing(null);
  }

  async function save(clear = false) {
    if (!editing) return;
    const g = groups.find((x) => x.key === editing.key);
    if (!g) return;
    if (!clear && editing.points.length < 3) {
      setMessage({ ok: false, text: t('Draw at least 3 corners.', 'ارسم 3 أركان على الأقل.') });
      return;
    }
    if (clear && !window.confirm(t(`Remove the outline of "${zoneLabel(g)}"?`, `حذف حدود "${zoneLabel(g)}"؟`))) return;
    setBusy(true);
    setMessage(null);
    try {
      const saved = await saveZoneOutline({ serviceAreaId: g.serviceAreaId, zoneName: g.zoneName, zoneNameAr: g.zoneNameAr, points: clear ? null : editing.points });
      setOutlines((cur) => {
        const next = new Map(cur);
        if (saved) next.set(g.key, saved.points); else next.delete(g.key);
        return next;
      });
      setEditing(null);
      setMessage({ ok: true, text: clear ? t('Outline removed.', 'تم حذف الحدود.') : t('Outline saved.', 'تم حفظ الحدود.') });
    } catch (e) {
      setMessage({ ok: false, text: zoneErrorMessage(e, t('Could not save the outline.', 'تعذر حفظ الحدود.')) });
    } finally {
      setBusy(false);
    }
  }

  const editingGroup = editing ? groups.find((g) => g.key === editing.key) : undefined;
  const toggle = (k: keyof Layers) => setLayers((cur) => ({ ...cur, [k]: !cur[k] }));
  const drawnCount = groups.filter((g) => (outlines.get(g.key)?.length ?? 0) >= 3).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('Zones map', 'خريطة المناطق')}</h1>
          <p className="text-sm text-gray-600">
            {t('Service areas, hubs, village centre points and zone outlines on one map. Outlines are a guide only: fees and zone choice do not change.',
              'مناطق الخدمة والمراكز الرئيسية ونقاط مراكز القرى وحدود المناطق على خريطة واحدة. الحدود للإرشاد فقط: لا تتغير الرسوم ولا اختيار المنطقة.')}
          </p>
        </div>
        <Link href="/delivery-zones" className="rounded-lg border bg-white px-4 py-2 text-sm"
          onClick={(e) => { if (editing?.dirty && !window.confirm(t('Discard the unsaved outline?', 'تجاهل الحدود غير المحفوظة؟'))) e.preventDefault(); }}>
          {t('Back to zones', 'العودة إلى المناطق')}
        </Link>
      </div>

      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {message && <p role={message.ok ? 'status' : 'alert'} className={`rounded p-3 text-sm ${message.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{message.text}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-2">
          <div className="flex flex-wrap gap-3 text-sm" role="group" aria-label={t('Show on map', 'إظهار على الخريطة')}>
            {([
              ['areas', t('Service areas', 'مناطق الخدمة'), AREA],
              ['hubs', t('Hubs', 'المراكز الرئيسية'), HUB],
              ['farRate', t('Long-distance rate circle', 'دائرة سعر المسافات الطويلة'), FAR],
              ['villages', t('Village centre points', 'نقاط مراكز القرى'), '#6b7280'],
              ['outlines', t('Zone outlines', 'حدود المناطق'), '#16a34a'],
            ] as Array<[keyof Layers, string, string]>).filter(([k]) => k !== 'farRate' || longCircle).map(([k, label, color]) => (
              <label key={k} className="flex items-center gap-1.5 rounded-full border bg-white px-3 py-1">
                <input type="checkbox" checked={layers[k]} onChange={() => toggle(k)} />
                <span aria-hidden="true" style={{ background: color }} className="inline-block h-2.5 w-2.5 rounded-full" />
                {label}
              </label>
            ))}
          </div>
          <div ref={box} className="z-0 h-[70vh] min-h-[420px] w-full overflow-hidden rounded-xl border border-gray-200" style={{ cursor: editing ? 'crosshair' : undefined }}
            role="application" aria-label={t('Zones map', 'خريطة المناطق')} data-testid="zones-map" />
          {loading && <p className="text-sm text-gray-500">{t('Loading…', 'جارٍ التحميل…')}</p>}
        </div>

        <aside className="space-y-3">
          {editing && editingGroup ? (
            <div className="space-y-3 rounded-xl border-2 bg-white p-4" style={{ borderColor: editingGroup.color }} data-testid="outline-editor">
              <p className="font-semibold">{t('Drawing', 'رسم')}: {zoneLabel(editingGroup)}</p>
              <ul className="list-disc space-y-1 ps-5 text-sm text-gray-700">
                <li>{t('Click on the map along the streets to add corners, in order around the zone.', 'اضغط على الخريطة على طول الشوارع لإضافة الأركان بالترتيب حول المنطقة.')}</li>
                <li>{t('Drag a corner to move it; drag a small dot between corners to add one there.', 'اسحب الركن لتحريكه، واسحب النقطة الصغيرة بين ركنين لإضافة ركن هناك.')}</li>
                <li>{t('Right-click a corner to remove it.', 'اضغط بزر الفأرة الأيمن على الركن لحذفه.')}</li>
              </ul>
              <p className="text-sm text-gray-600">{t('Corners', 'الأركان')}: {editing.points.length}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="rounded-lg border bg-white px-3 py-1.5 text-sm disabled:opacity-50" disabled={busy || !editing.points.length}
                  onClick={() => setEditing((cur) => (cur ? { ...cur, points: cur.points.slice(0, -1), dirty: true } : cur))}>{t('Undo last corner', 'تراجع عن آخر ركن')}</button>
                <button type="button" className="rounded-lg border bg-white px-3 py-1.5 text-sm disabled:opacity-50" disabled={busy || !editing.points.length}
                  onClick={() => { if (window.confirm(t('Start this outline again?', 'البدء في رسم الحدود من جديد؟'))) setEditing((cur) => (cur ? { ...cur, points: [], dirty: true } : cur)); }}>{t('Start again', 'ابدأ من جديد')}</button>
              </div>
              <div className="flex flex-wrap gap-2 border-t pt-3">
                <button type="button" data-testid="outline-save" className="rounded-lg bg-hatly-orange px-4 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={busy || !editing.dirty || editing.points.length < 3} onClick={() => void save()}>
                  {busy ? t('Saving…', 'جارٍ الحفظ…') : t('Save outline', 'حفظ الحدود')}
                </button>
                <button type="button" className="rounded-lg border bg-white px-4 py-2 text-sm" disabled={busy} onClick={cancelEdit}>{t('Cancel', 'إلغاء')}</button>
                {outlines.has(editing.key) && (
                  <button type="button" className="rounded-lg border border-red-200 bg-white px-4 py-2 text-sm text-red-700" disabled={busy} onClick={() => void save(true)}>{t('Remove outline', 'حذف الحدود')}</button>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border bg-white p-4 text-sm text-gray-700">
              {canManage
                ? t('Choose "Draw" on a zone below, then click along its streets on the map.', 'اختر "رسم" لإحدى المناطق بالأسفل، ثم اضغط على طول شوارعها على الخريطة.')
                : t('You can view the map. Drawing needs the service-areas permission.', 'يمكنك عرض الخريطة. الرسم يحتاج صلاحية مناطق الخدمة.')}
              <p className="mt-2 text-gray-500">{t('Outlines drawn', 'الحدود المرسومة')}: {drawnCount} / {groups.length}</p>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="zones-map-warnings">
              <p className="mb-1 font-semibold">{t('Worth a look', 'يستحق المراجعة')}</p>
              <ul className="list-disc space-y-1 ps-5">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}

          <ul className="divide-y overflow-hidden rounded-xl border bg-white">
            {groups.map((g) => {
              const has = (outlines.get(g.key)?.length ?? 0) >= 3;
              return (
                <li key={g.key} className={`flex items-center gap-2 px-3 py-2 ${editing?.key === g.key ? 'bg-orange-50' : ''}`} data-testid="zones-map-zone">
                  <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-sm" style={{ background: g.color }} />
                  <button type="button" className="min-w-0 flex-1 text-start" onClick={() => zoomTo(g)}>
                    <span className="block truncate text-sm font-medium">{zoneLabel(g)}</span>
                    <span className="block text-xs text-gray-500">
                      {t('Villages', 'القرى والأحياء')}: {g.villages.length} · {has ? t('outline drawn', 'الحدود مرسومة') : t('no outline yet', 'لا توجد حدود بعد')}{g.isActive ? '' : ` · ${t('inactive', 'غير نشطة')}`}
                    </span>
                  </button>
                  {canManage && (
                    <button type="button" className="rounded-lg border px-2.5 py-1 text-xs disabled:opacity-50" disabled={busy || editing?.key === g.key} onClick={() => startEdit(g)}>
                      {has ? t('Edit', 'تعديل') : t('Draw', 'رسم')}
                    </button>
                  )}
                </li>
              );
            })}
            {!loading && groups.length === 0 && <li className="px-3 py-3 text-sm text-gray-500">{t('No delivery zones configured.', 'لا توجد مناطق توصيل.')}</li>}
          </ul>
        </aside>
      </div>
    </div>
  );
}
