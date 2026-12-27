"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, MapPin } from "lucide-react";
import {
  CitizenReport,
  DISTRICTS_LAMBAYEQUE,
  District,
  FloodSeverity,
  INITIAL_CITIZEN_REPORTS,
  ReportDateRange,
  StreetSearchItem,
  filterReportsByMapRange,
  findNearestDistrict,
} from "@/data/mockGeoData";
import type {
  FlyToTarget,
  LayerVisibility,
  SearchPinTarget,
} from "@/components/FloodMap";
import DistrictSearchBar from "@/components/DistrictSearchBar";
import BottomDock, { AppTab } from "@/components/BottomDock";
import LayersModal from "@/components/LayersModal";
import ReportPinPicker from "@/components/ReportPinPicker";
import ReportModal from "@/components/ReportModal";
import DropletRainOverlay from "@/components/DropletRainOverlay";
import ReportDetailCard from "@/components/ReportDetailCard";
import ExposedDetailCard, {
  ExposedFeatureDetail,
} from "@/components/ExposedDetailCard";
import DistrictBitacoraView from "@/components/DistrictBitacoraView";
import LegalInfoView, { LegalSectionId } from "@/components/LegalInfoView";
import LiquidToast, { ToastMessage } from "@/components/LiquidToast";
import MapErrorBoundary from "@/components/MapErrorBoundary";

const FloodMap = dynamic(() => import("@/components/FloodMap"), {
  ssr: false,
  loading: () => (
    <div className="h-full w-full bg-slate-100 flex items-center justify-center">
      <div className="liquid-glass rounded-full px-5 py-2.5 text-sm font-bold text-slate-700">
        Cargando mapa de Lambayeque...
      </div>
    </div>
  ),
});

type ReportStep = "idle" | "picking" | "form";

const CHICLAYO_DEFAULT = DISTRICTS_LAMBAYEQUE[0];

const APPLE_SPRING = {
  type: "spring" as const,
  bounce: 0,
  duration: 0.34,
};

function isWithinLambayeque(lng: number, lat: number): boolean {
  return lat >= -7.25 && lat <= -5.45 && lng >= -80.7 && lng <= -79.1;
}

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<AppTab>("map");
  const [selectedDistrict, setSelectedDistrict] =
    useState<District>(CHICLAYO_DEFAULT);

  const [layers, setLayers] = useState<LayerVisibility>({
    peligro: true,
    inundadas2017: false,
    elementosExpuestos: true,
    reportes: true,
  });
  const [reportDateRange, setReportDateRange] =
    useState<ReportDateRange>("todas");
  const [layersOpen, setLayersOpen] = useState(false);

  const [reports, setReports] = useState<CitizenReport[]>(
    INITIAL_CITIZEN_REPORTS
  );

  // Cargar reportes ciudadanos reales aprobados desde /api/reports (Supabase)
  useEffect(() => {
    const controller = new AbortController();

    async function fetchApprovedReports() {
      try {
        const res = await fetch("/api/reports?range=todas", {
          signal: controller.signal,
        });
        if (!res.ok) {
          console.error(`[HomePage] GET /api/reports respondió HTTP ${res.status}`);
          return;
        }
        const json = (await res.json()) as { reports?: CitizenReport[] };
        if (Array.isArray(json.reports)) {
          setReports(json.reports);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          console.error("[HomePage] Error cargando reportes aprobados:", err);
        }
      }
    }

    fetchApprovedReports();
    return () => controller.abort();
  }, []);
  const [selectedReport, setSelectedReport] = useState<CitizenReport | null>(
    null
  );
  const [selectedExposedItem, setSelectedExposedItem] =
    useState<ExposedFeatureDetail | null>(null);

  const [reportStep, setReportStep] = useState<ReportStep>("idle");
  const [legalSection, setLegalSection] = useState<LegalSectionId | null>(null);
  const [showDropletRain, setShowDropletRain] = useState(false);
  const [dockSplashKey, setDockSplashKey] = useState(0);

  const [mapCenter, setMapCenter] = useState<[number, number]>(
    CHICLAYO_DEFAULT.coordinates
  );
  const [isMapDragging, setIsMapDragging] = useState(false);

  const [flyToTarget, setFlyToTarget] = useState<FlyToTarget | null>(null);
  const [searchPin, setSearchPin] = useState<SearchPinTarget | null>(null);
  const [userLocation, setUserLocation] = useState<[number, number] | null>(
    null
  );
  const [isLocating, setIsLocating] = useState(false);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback(
    (text: string, tone: "success" | "info" = "info") => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      setToast({ id: Date.now(), text, tone });
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
      }, 3400);
    },
    []
  );

  const mapVisibleReports = useMemo(
    () => filterReportsByMapRange(reports, reportDateRange),
    [reports, reportDateRange]
  );

  const handleSelectDistrict = useCallback((district: District) => {
    setSelectedDistrict(district);
    setSelectedReport(null);
    setSelectedExposedItem(null);
    setSearchPin(null);
    setFlyToTarget({
      coordinates: district.coordinates,
      zoom: district.zoom,
      id: Date.now(),
    });
  }, []);

  const handleSelectStreet = useCallback((street: StreetSearchItem) => {
    const parent =
      DISTRICTS_LAMBAYEQUE.find((d) => d.id === street.districtId) ??
      findNearestDistrict(street.coordinates[0], street.coordinates[1]);
    setSelectedDistrict(parent);
    setSelectedReport(null);
    setSelectedExposedItem(null);
    setSearchPin({
      name: street.name,
      coordinates: street.coordinates,
    });
    setFlyToTarget({
      coordinates: street.coordinates,
      zoom: street.zoom,
      id: Date.now(),
    });
  }, []);

  const handleToggleLayer = useCallback((key: keyof LayerVisibility) => {
    setLayers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (key === "reportes" && !next.reportes) {
        setSelectedReport(null);
      }
      if (key === "elementosExpuestos" && !next.elementosExpuestos) {
        setSelectedExposedItem(null);
      }
      return next;
    });
  }, []);

  const handleLocateMe = useCallback(() => {
    if (!navigator.geolocation) {
      setFlyToTarget({
        coordinates: CHICLAYO_DEFAULT.coordinates,
        zoom: CHICLAYO_DEFAULT.zoom,
        id: Date.now(),
      });
      showToast("GPS no disponible. Centrando en Chiclayo.", "info");
      return;
    }

    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        const coords: [number, number] = [
          pos.coords.longitude,
          pos.coords.latitude,
        ];
        if (isWithinLambayeque(coords[0], coords[1])) {
          const nearest = findNearestDistrict(coords[0], coords[1]);
          setSelectedDistrict(nearest);
          setUserLocation(coords);
          setFlyToTarget({
            coordinates: coords,
            zoom: 15.2,
            id: Date.now(),
          });
          showToast(`Ubicado en ${nearest.name}`, "success");
        } else {
          setSelectedDistrict(CHICLAYO_DEFAULT);
          setFlyToTarget({
            coordinates: CHICLAYO_DEFAULT.coordinates,
            zoom: CHICLAYO_DEFAULT.zoom,
            id: Date.now(),
          });
          showToast(
            "Estás fuera de Lambayeque. Centrando en Chiclayo.",
            "info"
          );
        }
      },
      () => {
        setIsLocating(false);
        setFlyToTarget({
          coordinates: CHICLAYO_DEFAULT.coordinates,
          zoom: CHICLAYO_DEFAULT.zoom,
          id: Date.now(),
        });
        showToast("Permiso de GPS denegado. Centrando en Chiclayo.", "info");
      },
      { enableHighAccuracy: true, timeout: 7000, maximumAge: 60000 }
    );
  }, [showToast]);

  const handlePressLayers = () => {
    setSelectedReport(null);
    setSelectedExposedItem(null);
    setReportStep("idle");
    if (activeTab !== "map") {
      setActiveTab("map");
      setLayersOpen(true);
    } else {
      setLayersOpen((prev) => !prev);
    }
  };

  const handlePressAddReport = () => {
    setSelectedReport(null);
    setSelectedExposedItem(null);
    setLayersOpen(false);
    if (reportStep !== "idle") {
      setReportStep("idle");
      return;
    }
    setActiveTab("map");
    setReportStep("picking");
  };

  const handlePressBitacora = () => {
    setLayersOpen(false);
    setReportStep("idle");
    setSelectedReport(null);
    setSelectedExposedItem(null);
    setActiveTab((prev) => (prev === "bitacora" ? "map" : "bitacora"));
  };

  const handleSubmitReport = async (payload: {
    autor: string;
    nivel: FloodSeverity;
    fechaEvento: string;
    photoBlobs: Blob[];
    turnstileToken: string;
  }) => {
    const [lng, lat] = mapCenter;
    const nearest = findNearestDistrict(lng, lat);

    const formData = new FormData();
    formData.append("autor", payload.autor);
    formData.append("nivel", payload.nivel);
    formData.append("fechaEvento", payload.fechaEvento);
    formData.append("lng", String(lng));
    formData.append("lat", String(lat));
    formData.append("turnstileToken", payload.turnstileToken);

    payload.photoBlobs.forEach((blob, idx) => {
      formData.append("photos", blob, `evidencia-${idx + 1}.jpg`);
    });

    const res = await fetch("/api/reports", {
      method: "POST",
      body: formData,
    });

    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
    };

    if (!res.ok) {
      throw new Error(
        json.error ??
          "No se pudo enviar el reporte. Revisa tu conexión e intenta nuevamente."
      );
    }

    setReportStep("idle");
    setShowDropletRain(true);
    setSelectedDistrict(nearest);
  };

  const handleDropletDockSplash = useCallback(() => {
    setDockSplashKey((k) => k + 1);
  }, []);

  const handleDropletRainComplete = useCallback(() => {
    setShowDropletRain(false);
    showToast("Reporte enviado. Se publicará tras revisión manual.", "success");
  }, [showToast]);

  const handleMapBackgroundClick = useCallback(() => {
    setSelectedReport(null);
    setSelectedExposedItem(null);
    setLayersOpen(false);
  }, []);

  const reportStepRef = useRef<ReportStep>(reportStep);
  useEffect(() => {
    reportStepRef.current = reportStep;
  }, [reportStep]);

  const handleSelectReportFromMap = useCallback((report: CitizenReport) => {
    if (reportStepRef.current === "idle") {
      setLayersOpen(false);
      setSelectedExposedItem(null);
      setSelectedReport(report);
    }
  }, []);

  const handleSelectExposedFromMap = useCallback((item: ExposedFeatureDetail) => {
    if (reportStepRef.current === "idle") {
      setLayersOpen(false);
      setSelectedReport(null);
      setSelectedExposedItem(item);
    }
  }, []);

  // Accesibilidad por teclado: Escape cierra el overlay superior activo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (legalSection) {
        setLegalSection(null);
      } else if (selectedReport) {
        setSelectedReport(null);
      } else if (selectedExposedItem) {
        setSelectedExposedItem(null);
      } else if (reportStep !== "idle") {
        setReportStep("idle");
      } else if (layersOpen) {
        setLayersOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [legalSection, selectedReport, selectedExposedItem, reportStep, layersOpen]);

  // Evita que iOS/Android deje el viewport desplazado fuera de pantalla tras cerrar el teclado virtual
  useEffect(() => {
    const resetViewportScroll = () => {
      setTimeout(() => {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
          window.scrollTo({ top: 0, left: 0, behavior: "instant" });
        }
      }, 60);
    };
    window.addEventListener("focusout", resetViewportScroll);
    window.visualViewport?.addEventListener("resize", resetViewportScroll);
    return () => {
      window.removeEventListener("focusout", resetViewportScroll);
      window.visualViewport?.removeEventListener("resize", resetViewportScroll);
    };
  }, []);

  const isReporting = reportStep !== "idle";

  return (
    <main
      data-map-dragging={isMapDragging ? "true" : undefined}
      className="h-[100dvh] w-screen overflow-hidden relative select-none bg-slate-100"
    >
      {/* 100% Fullscreen Interactive MapLibre GL JS Canvas (aislado con ErrorBoundary) */}
      <MapErrorBoundary>
        <FloodMap
          layers={layers}
          reports={mapVisibleReports}
          selectedReportId={selectedReport?.id ?? null}
          flyToTarget={flyToTarget}
          userLocation={userLocation}
          searchPin={reportStep === "idle" ? searchPin : null}
          trackCenterLive={reportStep === "picking"}
          onSelectReport={handleSelectReportFromMap}
          onSelectExposedItem={handleSelectExposedFromMap}
          onCenterChange={setMapCenter}
          onDraggingChange={setIsMapDragging}
          onMapClickBackground={handleMapBackgroundClick}
          onDismissSearchPin={() => setSearchPin(null)}
        />
      </MapErrorBoundary>

      {/* Top Floating Toast */}
      <LiquidToast toast={toast} />

      {/* MAP MODE: Top Search Bar (Districts & Streets) + Floating GPS Button */}
      <AnimatePresence>
        {activeTab === "map" && (
          <>
            <motion.header
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={APPLE_SPRING}
              className="pointer-events-none fixed top-0 left-0 right-0 z-25 px-4 pt-safe"
            >
              <div className="pointer-events-auto">
                <DistrictSearchBar
                  selectedDistrict={selectedDistrict}
                  onSelectDistrict={handleSelectDistrict}
                  onSelectStreet={handleSelectStreet}
                  onClearSearch={() => setSearchPin(null)}
                />
              </div>
            </motion.header>

            {reportStep !== "form" && (
              <motion.div
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={APPLE_SPRING}
                className="fixed right-4 z-20"
                style={{
                  top: "calc(max(14px, env(safe-area-inset-top)) + 58px)",
                }}
              >
                <button
                  type="button"
                  onClick={handleLocateMe}
                  disabled={isLocating}
                  aria-label="Ubicar mi posición exacta con GPS"
                  className="w-[44px] h-[44px] rounded-full liquid-glass liquid-press flex items-center justify-center text-slate-950 disabled:opacity-75"
                >
                  {isLocating ? (
                    <Loader2
                      className="w-5 h-5 animate-spin text-cyan-600"
                      strokeWidth={2.2}
                    />
                  ) : (
                    <MapPin
                      className="w-[22px] h-[22px] text-slate-950 fill-slate-950/12"
                      strokeWidth={2.1}
                    />
                  )}
                </button>
              </motion.div>
            )}
          </>
        )}
      </AnimatePresence>

      {/* Capas Floating Panel (click outside closes, no X) */}
      <AnimatePresence>
        {activeTab === "map" && layersOpen && !isReporting && (
          <LayersModal
            layers={layers}
            reportRange={reportDateRange}
            reportsMatchedCount={mapVisibleReports.length}
            onToggleLayer={handleToggleLayer}
            onChangeReportRange={setReportDateRange}
            onClose={() => setLayersOpen(false)}
          />
        )}
      </AnimatePresence>

      {/* Step 1: Center Map Pin Picker */}
      <AnimatePresence>
        {activeTab === "map" && reportStep === "picking" && (
          <ReportPinPicker
            coordinates={mapCenter}
            isDragging={isMapDragging}
            onCancel={() => setReportStep("idle")}
            onConfirm={() => setReportStep("form")}
          />
        )}
      </AnimatePresence>

      {/* Step 2: Reportar inundación Modal (stays mounted while viewing LegalInfoView so form inputs are preserved) */}
      <AnimatePresence>
        {activeTab === "map" && reportStep === "form" && (
          <ReportModal
            coordinates={mapCenter}
            onClose={() => setReportStep("idle")}
            onReposition={() => setReportStep("picking")}
            onOpenLegal={(section) => setLegalSection(section)}
            onSubmit={handleSubmitReport}
          />
        )}
      </AnimatePresence>

      {/* District Exposed Elements, Monitoreo SENAMHI & Bitácora View */}
      <AnimatePresence>
        {activeTab === "bitacora" && (
          <DistrictBitacoraView
            district={selectedDistrict}
            reports={reports}
            isDetailOpen={selectedReport !== null}
            onChangeDistrict={handleSelectDistrict}
            onSelectReport={(rep) => setSelectedReport(rep)}
            onRequestAddReport={handlePressAddReport}
            onOpenLegal={(section) => setLegalSection(section ?? "aviso")}
          />
        )}
      </AnimatePresence>

      {/* Dedicated Fullscreen Legal Info View (overlaid at z-60 so underlying views/form keep state) */}
      <AnimatePresence>
        {legalSection && (
          <LegalInfoView
            key={legalSection}
            initialSection={legalSection}
            onBack={() => setLegalSection(null)}
          />
        )}
      </AnimatePresence>

      {/* Reusable Expanding Report Detail Card (Map & Bitácora — click outside closes, no X) */}
      <AnimatePresence>
        {selectedReport && !isReporting && (
          <ReportDetailCard
            key={selectedReport.id}
            report={selectedReport}
            backdropVariant={activeTab === "bitacora" ? "bitacora" : "map"}
            onClose={() => setSelectedReport(null)}
          />
        )}
      </AnimatePresence>

      {/* Exposed Element Detail Card (Grouped Housing Zone, School, or Hospital — click outside closes) */}
      <AnimatePresence>
        {activeTab === "map" && selectedExposedItem && !isReporting && (
          <ExposedDetailCard
            key={selectedExposedItem.id}
            item={selectedExposedItem}
            onClose={() => setSelectedExposedItem(null)}
          />
        )}
      </AnimatePresence>

      {/* Falling Droplet + Rain Cascade into Bottom Dock */}
      {showDropletRain && (
        <DropletRainOverlay
          onDockSplash={handleDropletDockSplash}
          onComplete={handleDropletRainComplete}
        />
      )}

      {/* Persistent Bottom Liquid Glass Command Dock (centered 3-column icons + spring highlight) */}
      <BottomDock
        activeTab={activeTab}
        layersOpen={layersOpen}
        isReporting={isReporting}
        splashKey={dockSplashKey}
        onPressLayers={handlePressLayers}
        onPressAddReport={handlePressAddReport}
        onPressBitacora={handlePressBitacora}
      />
    </main>
  );
}
