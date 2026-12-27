"use client";

import { memo, useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import {
  CitizenReport,
  FALLBACK_FLOOD_PHOTO,
  SEVERITY_META,
  findNearestDistrict,
} from "@/data/mockGeoData";
import type {
  ExposedFeatureDetail,
  HazardLevelKey,
} from "@/components/ExposedDetailCard";

let pmtilesProtocolRegistered = false;
function ensurePmtilesProtocol() {
  if (pmtilesProtocolRegistered) return;
  const protocol = new Protocol();
  maplibregl.addProtocol("pmtiles", protocol.tile);
  pmtilesProtocolRegistered = true;
}

function createBadgeImageData(kind: "colegio" | "hospital"): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const size = 56;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { width: size, height: size, data: new Uint8ClampedArray(size * size * 4) };
  }

  const cx = size / 2;
  const cy = size / 2;
  const r = 21;

  // Soft elevation shadow
  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.34)";
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 2;

  // Outer white halo + colored circle
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = kind === "colegio" ? "#2563eb" : "#e11d48";
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#ffffff";

  if (kind === "hospital") {
    // Crisp medical cross (+)
    const barW = 6.5;
    const barL = 19;
    ctx.beginPath();
    ctx.roundRect(cx - barW / 2, cy - barL / 2, barW, barL, 2);
    ctx.roundRect(cx - barL / 2, cy - barW / 2, barL, barW, 2);
    ctx.fill();
  } else {
    // Crisp graduation cap (colegio)
    ctx.beginPath();
    ctx.moveTo(cx, cy - 9.5);
    ctx.lineTo(cx + 12, cy - 3);
    ctx.lineTo(cx, cy + 3.5);
    ctx.lineTo(cx - 12, cy - 3);
    ctx.closePath();
    ctx.fill();

    // Cap base
    ctx.beginPath();
    ctx.moveTo(cx - 7, cy + 1);
    ctx.lineTo(cx - 7, cy + 6.5);
    ctx.quadraticCurveTo(cx, cy + 10.5, cx + 7, cy + 6.5);
    ctx.lineTo(cx + 7, cy + 1);
    ctx.lineTo(cx, cy + 4.8);
    ctx.closePath();
    ctx.fill();

    // Tassel
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx + 10.5, cy - 2);
    ctx.lineTo(cx + 10.5, cy + 6);
    ctx.stroke();
  }

  const imgData = ctx.getImageData(0, 0, size, size);
  return { width: size, height: size, data: imgData.data };
}

export interface LayerVisibility {
  peligro: boolean;
  inundadas2017: boolean;
  elementosExpuestos: boolean;
  reportes: boolean;
}

export interface FlyToTarget {
  coordinates: [number, number];
  zoom: number;
  id: number;
}

export interface SearchPinTarget {
  name: string;
  coordinates: [number, number];
}

interface FloodMapProps {
  layers: LayerVisibility;
  reports: CitizenReport[];
  selectedReportId: string | null;
  flyToTarget: FlyToTarget | null;
  userLocation: [number, number] | null;
  searchPin?: SearchPinTarget | null;
  trackCenterLive?: boolean;
  onSelectReport: (report: CitizenReport) => void;
  onSelectExposedItem: (item: ExposedFeatureDetail) => void;
  onCenterChange: (coords: [number, number]) => void;
  onDraggingChange: (isDragging: boolean) => void;
  onMapClickBackground: () => void;
  onDismissSearchPin?: () => void;
}

const INITIAL_CENTER: [number, number] = [-79.8409, -6.7714];
const INITIAL_ZOOM = 13.7;
const MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

function resolvePmtilesSourceUrl(origin: string): string {
  const configured = process.env.NEXT_PUBLIC_PMTILES_URL?.trim();
  if (configured) {
    return configured.startsWith("pmtiles://")
      ? configured
      : `pmtiles://${configured}`;
  }
  return `pmtiles://${origin}/api/tiles/cenepred_peligro.pmtiles`;
}

function ensureGore2017Layers(map: maplibregl.Map, visible: boolean) {
  if (!map.getSource("gore2017-source")) {
    map.addSource("gore2017-source", {
      type: "geojson",
      data: "/data/gore_2017.geojson",
    });
  }

  const beforeId = map.getLayer("exposed-manzanas-fill")
    ? "exposed-manzanas-fill"
    : undefined;
  const visibility = visible ? "visible" : "none";

  if (!map.getLayer("gore2017-fill")) {
    map.addLayer(
      {
        id: "gore2017-fill",
        type: "fill",
        source: "gore2017-source",
        layout: { visibility },
        paint: {
          "fill-color": [
            "interpolate",
            ["linear"],
            ["coalesce", ["get", "area_ha"], 0.5],
            0.05,
            "#06b6d4",
            1.5,
            "#3b82f6",
            8,
            "#4f46e5",
          ],
          "fill-opacity": 0.5,
        },
      },
      beforeId
    );
  }

  if (!map.getLayer("gore2017-outline")) {
    map.addLayer(
      {
        id: "gore2017-outline",
        type: "line",
        source: "gore2017-source",
        layout: { visibility },
        paint: {
          "line-color": "#3730a3",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            11,
            0.8,
            15,
            1.6,
          ],
          "line-opacity": 0.72,
        },
      },
      beforeId
    );
  }
}

function FloodMap({
  layers,
  reports,
  selectedReportId,
  flyToTarget,
  userLocation,
  searchPin = null,
  trackCenterLive = false,
  onSelectReport,
  onSelectExposedItem,
  onCenterChange,
  onDraggingChange,
  onMapClickBackground,
  onDismissSearchPin,
}: FloodMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleLoadedRef = useRef(false);
  const reportMarkersRef = useRef<maplibregl.Marker[]>([]);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const searchMarkerRef = useRef<maplibregl.Marker | null>(null);
  const layersRef = useRef(layers);
  const trackCenterLiveRef = useRef(trackCenterLive);

  const onSelectReportRef = useRef(onSelectReport);
  const onSelectExposedItemRef = useRef(onSelectExposedItem);
  const onCenterChangeRef = useRef(onCenterChange);
  const onDraggingChangeRef = useRef(onDraggingChange);
  const onMapClickBackgroundRef = useRef(onMapClickBackground);
  const onDismissSearchPinRef = useRef(onDismissSearchPin);

  useEffect(() => {
    layersRef.current = layers;
    trackCenterLiveRef.current = trackCenterLive;
    onSelectReportRef.current = onSelectReport;
    onSelectExposedItemRef.current = onSelectExposedItem;
    onCenterChangeRef.current = onCenterChange;
    onDraggingChangeRef.current = onDraggingChange;
    onMapClickBackgroundRef.current = onMapClickBackground;
    onDismissSearchPinRef.current = onDismissSearchPin;
  }, [
    layers,
    trackCenterLive,
    onSelectReport,
    onSelectExposedItem,
    onCenterChange,
    onDraggingChange,
    onMapClickBackground,
    onDismissSearchPin,
  ]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    ensurePmtilesProtocol();

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: MAP_STYLE_URL,
      center: INITIAL_CENTER,
      zoom: INITIAL_ZOOM,
      minZoom: 8.5,
      maxZoom: 18.5,
      attributionControl: false,
    });

    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      "bottom-left"
    );

    // Ensure OpenFreeMap attribution starts collapsed inside its "i" button on all viewports
    const collapseAttribution = () => {
      const attrib = containerRef.current?.querySelector(".maplibregl-ctrl-attrib");
      if (attrib) {
        attrib.classList.remove("maplibregl-compact-show");
        attrib.removeAttribute("open");
      }
    };
    collapseAttribution();
    requestAnimationFrame(collapseAttribution);

    mapRef.current = map;

    map.on("load", () => {
      styleLoadedRef.current = true;
      collapseAttribution();
      setTimeout(collapseAttribution, 120);

      const origin = window.location.origin;

      // Register crisp hi-DPI canvas badges for Colegios & Hospitales
      if (!map.hasImage("icon-colegio")) {
        map.addImage("icon-colegio", createBadgeImageData("colegio"), {
          pixelRatio: 2,
        });
      }
      if (!map.hasImage("icon-hospital")) {
        map.addImage("icon-hospital", createBadgeImageData("hospital"), {
          pixelRatio: 2,
        });
      }

      // Capa 1: CENEPRED SIGRID (Huellas de susceptibilidad + Áreas de exposición) vía PMTiles
      // En producción configurar NEXT_PUBLIC_PMTILES_URL apuntando a Cloudflare R2
      map.addSource("cenepred-source", {
        type: "vector",
        url: resolvePmtilesSourceUrl(origin),
      });

      map.addLayer({
        id: "cenepred-fill",
        type: "fill",
        source: "cenepred-source",
        "source-layer": "cenepred",
        layout: {
          visibility: layers.peligro ? "visible" : "none",
        },
        paint: {
          "fill-color": [
            "match",
            ["get", "nivel_riesgo"],
            "muy_alto",
            "#ef4444",
            "alto",
            "#f59e0b",
            "medio",
            "#fde047",
            "#fb923c",
          ],
          "fill-opacity": [
            "match",
            ["get", "nivel_riesgo"],
            "muy_alto",
            0.46,
            "alto",
            0.38,
            "medio",
            0.26,
            0.34,
          ],
        },
      });

      map.addLayer({
        id: "cenepred-outline",
        type: "line",
        source: "cenepred-source",
        "source-layer": "cenepred",
        layout: {
          visibility: layers.peligro ? "visible" : "none",
        },
        paint: {
          "line-color": [
            "match",
            ["get", "nivel_riesgo"],
            "muy_alto",
            "#dc2626",
            "alto",
            "#d97706",
            "medio",
            "#ca8a04",
            "#ea580c",
          ],
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            9,
            0.6,
            14,
            1.4,
          ],
          "line-opacity": 0.68,
        },
      });

      // Capa 2: Zonas Inundadas 2017 (GORE Lambayeque — 1.05 MB)
      // Carga diferida (lazy): solo se descarga si la capa está activa inicialmente o al activarla
      if (layersRef.current.inundadas2017) {
        ensureGore2017Layers(map, true);
      }

      // Capa 3: Elementos Expuestos (Viviendas en manzanas pintadas de verde + Colegios + Hospitales)
      const expVis = layersRef.current.elementosExpuestos ? "visible" : "none";

      map.addSource("manzanas-expuestas-source", {
        type: "geojson",
        data: "/data/manzanas_expuestas.geojson",
      });

      map.addLayer({
        id: "exposed-manzanas-fill",
        type: "fill",
        source: "manzanas-expuestas-source",
        minzoom: 11.5,
        layout: { visibility: expVis },
        paint: {
          "fill-color": "#0d9488",
          "fill-opacity": 0.3,
        },
      });

      map.addLayer({
        id: "exposed-manzanas-outline",
        type: "line",
        source: "manzanas-expuestas-source",
        minzoom: 13,
        layout: { visibility: expVis },
        paint: {
          "line-color": "#0f766e",
          "line-width": 0.9,
          "line-opacity": 0.65,
        },
      });

      map.addSource("infraestructura-expuesta-source", {
        type: "geojson",
        data: "/data/infraestructura_expuesta.geojson",
      });

      map.addLayer({
        id: "exposed-colegios-layer",
        type: "symbol",
        source: "infraestructura-expuesta-source",
        filter: ["==", ["get", "tipo"], "colegio"],
        minzoom: 11.5,
        layout: {
          visibility: expVis,
          "icon-image": "icon-colegio",
          "icon-size": [
            "interpolate",
            ["linear"],
            ["zoom"],
            11.5,
            0.62,
            15,
            0.92,
          ],
          "icon-allow-overlap": false,
        },
      });

      map.addLayer({
        id: "exposed-hospitales-layer",
        type: "symbol",
        source: "infraestructura-expuesta-source",
        filter: ["==", ["get", "tipo"], "hospital"],
        minzoom: 11,
        layout: {
          visibility: expVis,
          "icon-image": "icon-hospital",
          "icon-size": [
            "interpolate",
            ["linear"],
            ["zoom"],
            11,
            0.68,
            15,
            0.98,
          ],
          "icon-allow-overlap": true,
        },
      });
    });

    map.on("error", (ev) => {
      console.error("[FloodMap] Error de MapLibre:", ev.error);
    });

    map.on("movestart", () => onDraggingChangeRef.current(true));

    map.on("move", () => {
      // Evita re-renderizar HomePage 60 veces/seg cuando el usuario solo explora el mapa
      if (!trackCenterLiveRef.current) return;
      const center = map.getCenter();
      onCenterChangeRef.current([
        Number(center.lng.toFixed(5)),
        Number(center.lat.toFixed(5)),
      ]);
    });

    map.on("moveend", () => {
      onDraggingChangeRef.current(false);
      const center = map.getCenter();
      onCenterChangeRef.current([
        Number(center.lng.toFixed(5)),
        Number(center.lat.toFixed(5)),
      ]);
    });

    map.on("click", (e) => {
      const pointLayers = [
        "exposed-hospitales-layer",
        "exposed-colegios-layer",
      ].filter((id) => Boolean(map.getLayer(id)));

      if (pointLayers.length > 0) {
        const hits = map.queryRenderedFeatures(e.point, {
          layers: pointLayers,
        });
        if (hits.length > 0) {
          const hit = hits[0];
          const props = hit.properties ?? {};
          const layerId = hit.layer.id;
          if (layerId === "exposed-hospitales-layer") {
            onSelectExposedItemRef.current({
              kind: "hospital",
              id: String(props.id ?? ""),
              nombre: String(props.nombre ?? "Establecimiento de salud"),
              distrito: String(props.distrito ?? "Lambayeque"),
              direccion: String(props.direccion ?? ""),
              categoria: String(props.categoria ?? "Establecimiento de salud"),
              institucion: String(props.institucion ?? ""),
              internamiento: Boolean(props.internamiento),
              origenZona: String(props.origenZona ?? "SIGRID"),
            });
            return;
          }
          if (layerId === "exposed-colegios-layer") {
            onSelectExposedItemRef.current({
              kind: "colegio",
              id: String(props.id ?? ""),
              nombre: String(props.nombre ?? "Institución Educativa"),
              distrito: String(props.distrito ?? "Lambayeque"),
              direccion: String(props.direccion ?? ""),
              alumnos: Number(props.alumnos ?? 0),
              docentes: Number(props.docentes ?? 0),
              origenZona: String(props.origenZona ?? "SIGRID"),
            });
            return;
          }
        }
      }

      // Check colored flood polygons: GORE 2017 & CENEPRED Peligro de inundación
      const polygonLayers = ["gore2017-fill", "cenepred-fill"].filter((id) =>
        Boolean(map.getLayer(id))
      );

      if (polygonLayers.length > 0) {
        const polyHits = map.queryRenderedFeatures(e.point, {
          layers: polygonLayers,
        });
        if (polyHits.length > 0) {
          const detectedDist = findNearestDistrict(e.lngLat.lng, e.lngLat.lat);
          const goreHit = polyHits.find((h) => h.layer.id === "gore2017-fill");
          const cenepredHits = polyHits.filter(
            (h) => h.layer.id === "cenepred-fill"
          );

          const rankMap: Record<string, number> = {
            muy_alto: 3,
            alto: 2,
            medio: 1,
          };
          const bestCenepred = cenepredHits.sort((a, b) => {
            const ra = rankMap[String(a.properties?.nivel_riesgo ?? "alto")] ?? 0;
            const rb = rankMap[String(b.properties?.nivel_riesgo ?? "alto")] ?? 0;
            return rb - ra;
          })[0];

          const normalizeLevel = (raw: unknown): HazardLevelKey => {
            const s = String(raw ?? "alto");
            if (s === "muy_alto" || s === "alto" || s === "medio") return s;
            return "alto";
          };

          if (goreHit) {
            const gp = goreHit.properties ?? {};
            onSelectExposedItemRef.current({
              kind: "gore2017",
              id: `gore-${gp.id ?? Date.now()}`,
              zoneNumber: Number(gp.id ?? 0),
              areaHa: Number(gp.area_ha ?? 0),
              distrito: detectedDist.name,
              overlappingHazard: bestCenepred
                ? normalizeLevel(bestCenepred.properties?.nivel_riesgo)
                : undefined,
            });
            return;
          }

          if (bestCenepred) {
            const cp = bestCenepred.properties ?? {};
            const nivel = normalizeLevel(cp.nivel_riesgo);
            const rawDist = String(cp.distrito ?? "").trim();
            const cleanDist =
              rawDist && rawDist.toLowerCase() !== "varios"
                ? detectedDist.name
                : detectedDist.name;
            const origenRaw = String(cp.origen ?? "sigrid_huellas");
            const origen =
              origenRaw === "sigrid_exposicion"
                ? "sigrid_exposicion"
                : "sigrid_huellas";
            const lugar = String(cp.lugar ?? "").trim();
            const tipoInu = String(cp.tipo_inu ?? "").trim();
            const fuente =
              String(cp.fuente ?? "").trim() ||
              (origen === "sigrid_exposicion"
                ? "CENEPRED — SIGRID (Áreas de exposición)"
                : "CENEPRED — SIGRID (Huellas de inundación)");

            onSelectExposedItemRef.current({
              kind: "peligro",
              id: `peligro-${nivel}-${e.lngLat.lng.toFixed(4)}-${e.lngLat.lat.toFixed(4)}`,
              nivel,
              distrito: cleanDist,
              lugar,
              origen,
              tipoInundacion: tipoInu,
              fuente,
              alsoFlooded2017: Boolean(goreHit),
            });
            return;
          }
        }
      }

      onMapClickBackgroundRef.current();
    });

    // Subtle pointer cursor over interactive markers & colored flood zones
    map.on("mousemove", (e) => {
      const hoverLayers = [
        "exposed-hospitales-layer",
        "exposed-colegios-layer",
        "gore2017-fill",
        "cenepred-fill",
      ].filter((id) => Boolean(map.getLayer(id)));
      if (hoverLayers.length === 0) return;
      const features = map.queryRenderedFeatures(e.point, {
        layers: hoverLayers,
      });
      map.getCanvas().style.cursor = features.length > 0 ? "pointer" : "";
    });

    return () => {
      reportMarkersRef.current.forEach((m) => m.remove());
      reportMarkersRef.current = [];
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      searchMarkerRef.current?.remove();
      searchMarkerRef.current = null;
      styleLoadedRef.current = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const cenepredVis = layers.peligro ? "visible" : "none";
    if (map.getLayer("cenepred-fill")) {
      map.setLayoutProperty("cenepred-fill", "visibility", cenepredVis);
      map.setLayoutProperty("cenepred-outline", "visibility", cenepredVis);
    }

    const goreVis = layers.inundadas2017 ? "visible" : "none";
    if (layers.inundadas2017 && !map.getSource("gore2017-source")) {
      ensureGore2017Layers(map, true);
    } else if (map.getLayer("gore2017-fill")) {
      map.setLayoutProperty("gore2017-fill", "visibility", goreVis);
      map.setLayoutProperty("gore2017-outline", "visibility", goreVis);
    }

    const expVis = layers.elementosExpuestos ? "visible" : "none";
    for (const layerId of [
      "exposed-manzanas-fill",
      "exposed-manzanas-outline",
      "exposed-colegios-layer",
      "exposed-hospitales-layer",
    ]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", expVis);
      }
    }
  }, [layers.peligro, layers.inundadas2017, layers.elementosExpuestos]);

  // Sync Citizen Report Pins: Photo-thumbnail card + dot if photo exists, OR dot-only if no photos (Image 2)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    reportMarkersRef.current.forEach((m) => m.remove());
    reportMarkersRef.current = [];

    if (!layers.reportes) return;

    reports.forEach((report) => {
      const meta = SEVERITY_META[report.nivel];
      const isSelected = report.id === selectedReportId;
      const hasPhotos = report.fotos.length > 0;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute(
        "aria-label",
        `Reporte en ${report.distritoNombre} (${report.fechaEvento}): ${meta.label}`
      );
      if (isSelected) {
        btn.style.zIndex = "10";
      }

      if (hasPhotos) {
        btn.className = "map-photo-pin";

        const thumbFrame = document.createElement("div");
        thumbFrame.className = "map-photo-thumb-frame";
        if (isSelected) {
          thumbFrame.style.transform = "scale(1.08)";
          thumbFrame.style.boxShadow = `0 0 0 2.5px ${meta.color}, 0 12px 26px rgba(15, 23, 42, 0.32)`;
        }

        const img = document.createElement("img");
        img.src = report.fotos[0];
        img.alt = `Foto reportada en ${report.distritoNombre}`;
        img.onerror = () => {
          img.src = FALLBACK_FLOOD_PHOTO;
        };
        thumbFrame.appendChild(img);

        if (report.fotos.length > 1) {
          const badge = document.createElement("span");
          badge.className = "map-photo-count-badge";
          badge.textContent = `${report.fotos.length}`;
          thumbFrame.appendChild(badge);
        }

        const dot = document.createElement("span");
        dot.className = "map-photo-dot";
        dot.style.backgroundColor = meta.dotColor;
        dot.style.boxShadow = `0 0 0 4px ${meta.ringColor}, 0 2px 8px rgba(15, 23, 42, 0.3)`;

        btn.appendChild(thumbFrame);
        btn.appendChild(dot);
      } else {
        // Photo-less report: clean colored dot only (Image 2 annotation)
        btn.className = "map-dot-only-pin";
        const dot = document.createElement("span");
        dot.className = "map-photo-dot";
        dot.style.width = isSelected ? "18px" : "15px";
        dot.style.height = isSelected ? "18px" : "15px";
        dot.style.backgroundColor = meta.dotColor;
        dot.style.boxShadow = isSelected
          ? `0 0 0 6px ${meta.ringColor}, 0 4px 12px rgba(15, 23, 42, 0.35)`
          : `0 0 0 4px ${meta.ringColor}, 0 2px 8px rgba(15, 23, 42, 0.3)`;
        btn.appendChild(dot);
      }

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        onSelectReportRef.current(report);
        map.flyTo({
          center: report.coordinates,
          zoom: Math.max(map.getZoom(), 15),
          duration: 650,
          essential: true,
        });
      });

      const marker = new maplibregl.Marker({
        element: btn,
        anchor: hasPhotos ? "bottom" : "center",
        offset: hasPhotos ? [0, 7] : [0, 0],
      })
        .setLngLat(report.coordinates)
        .addTo(map);

      reportMarkersRef.current.push(marker);
    });
  }, [layers.reportes, reports, selectedReportId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    userMarkerRef.current?.remove();
    userMarkerRef.current = null;

    if (!userLocation) return;

    const wrapper = document.createElement("div");
    wrapper.style.position = "relative";
    wrapper.style.width = "22px";
    wrapper.style.height = "22px";
    wrapper.style.display = "flex";
    wrapper.style.alignItems = "center";
    wrapper.style.justifyContent = "center";

    const pulse = document.createElement("span");
    pulse.className = "animate-location-pulse";
    pulse.style.position = "absolute";
    pulse.style.width = "20px";
    pulse.style.height = "20px";
    pulse.style.borderRadius = "9999px";
    pulse.style.backgroundColor = "rgba(6, 182, 212, 0.55)";

    const dot = document.createElement("span");
    dot.style.position = "relative";
    dot.style.width = "14px";
    dot.style.height = "14px";
    dot.style.borderRadius = "9999px";
    dot.style.backgroundColor = "#0284c7";
    dot.style.border = "2.5px solid #ffffff";
    dot.style.boxShadow = "0 2px 10px rgba(2, 132, 199, 0.5)";

    wrapper.appendChild(pulse);
    wrapper.appendChild(dot);

    userMarkerRef.current = new maplibregl.Marker({
      element: wrapper,
      anchor: "center",
    })
      .setLngLat(userLocation)
      .addTo(map);
  }, [userLocation]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    searchMarkerRef.current?.remove();
    searchMarkerRef.current = null;

    if (!searchPin) return;

    const wrap = document.createElement("div");
    wrap.style.display = "flex";
    wrap.style.flexDirection = "column";
    wrap.style.alignItems = "center";
    wrap.style.gap = "4px";
    wrap.style.pointerEvents = "auto";

    const pill = document.createElement("div");
    pill.style.display = "inline-flex";
    pill.style.alignItems = "center";
    pill.style.gap = "6px";
    pill.style.maxWidth = "220px";
    pill.style.padding = "4px 8px 4px 10px";
    pill.style.borderRadius = "9999px";
    pill.style.background = "rgba(15, 23, 42, 0.9)";
    pill.style.color = "#ffffff";
    pill.style.fontSize = "11.5px";
    pill.style.fontWeight = "600";
    pill.style.boxShadow = "0 6px 18px rgba(15, 23, 42, 0.28)";
    pill.style.border = "1px solid rgba(255, 255, 255, 0.25)";

    const label = document.createElement("span");
    label.textContent = searchPin.name;
    label.style.overflow = "hidden";
    label.style.textOverflow = "ellipsis";
    label.style.whiteSpace = "nowrap";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "Quitar marcador de búsqueda");
    closeBtn.style.background = "rgba(255, 255, 255, 0.16)";
    closeBtn.style.color = "#ffffff";
    closeBtn.style.border = "none";
    closeBtn.style.borderRadius = "9999px";
    closeBtn.style.width = "18px";
    closeBtn.style.height = "18px";
    closeBtn.style.fontSize = "13px";
    closeBtn.style.lineHeight = "1";
    closeBtn.style.cursor = "pointer";
    closeBtn.style.display = "inline-flex";
    closeBtn.style.alignItems = "center";
    closeBtn.style.justifyContent = "center";
    closeBtn.style.flexShrink = "0";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onDismissSearchPinRef.current?.();
    });

    pill.appendChild(label);
    pill.appendChild(closeBtn);

    const pinDot = document.createElement("span");
    pinDot.style.width = "14px";
    pinDot.style.height = "14px";
    pinDot.style.borderRadius = "9999px";
    pinDot.style.backgroundColor = "#0f172a";
    pinDot.style.border = "3px solid #a1fcff";
    pinDot.style.boxShadow = "0 3px 10px rgba(15, 23, 42, 0.35)";

    wrap.appendChild(pill);
    wrap.appendChild(pinDot);

    searchMarkerRef.current = new maplibregl.Marker({
      element: wrap,
      anchor: "bottom",
      offset: [0, 7],
    })
      .setLngLat(searchPin.coordinates)
      .addTo(map);
  }, [searchPin]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToTarget) return;

    map.flyTo({
      center: flyToTarget.coordinates,
      zoom: flyToTarget.zoom,
      duration: 1050,
      curve: 1.35,
      essential: true,
    });
  }, [flyToTarget]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full"
      aria-label="Mapa interactivo de inundaciones en Lambayeque"
    />
  );
}

export default memo(FloodMap);
