"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ExternalLink,
  Loader2,
  LogOut,
  MapPin,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { SEVERITY_META, type FloodSeverity } from "@/data/mockGeoData";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

type ReportStatus = "pendiente" | "aprobado" | "rechazado";

interface AdminReportItem {
  id: string;
  autor: string;
  nivel: FloodSeverity;
  fechaEvento: string;
  distritoId: string;
  distritoNombre: string;
  referencia: string;
  coordinates: [number, number];
  fotos: Array<{ key: string; url: string }>;
  estado: ReportStatus;
  rejectionReason: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

interface ModerationPanelProps {
  adminEmail: string;
}

const STATUS_TABS: Array<{ id: ReportStatus; label: string }> = [
  { id: "pendiente", label: "Pendientes" },
  { id: "aprobado", label: "Aprobados" },
  { id: "rechazado", label: "Rechazados" },
];

export default function ModerationPanel({ adminEmail }: ModerationPanelProps) {
  const router = useRouter();
  const [activeStatus, setActiveStatus] = useState<ReportStatus>("pendiente");
  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);

  const loadReports = useCallback(async (status: ReportStatus) => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/reports?estado=${status}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as {
        reports?: AdminReportItem[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      setReports(json.reports ?? []);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "No se pudieron cargar los reportes."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReports(activeStatus);
  }, [activeStatus, loadReports]);

  const filteredReports = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return reports;
    return reports.filter(
      (r) =>
        r.autor.toLowerCase().includes(q) ||
        r.distritoNombre.toLowerCase().includes(q) ||
        r.fechaEvento.includes(q) ||
        r.id.toLowerCase().includes(q)
    );
  }, [reports, searchQuery]);

  const handleModerate = async (
    reportId: string,
    action: "approve" | "reject"
  ) => {
    if (busyId) return;
    const reason = rejectReasons[reportId]?.trim();

    if (action === "reject") {
      const confirmed = window.confirm(
        "¿Rechazar este reporte y ELIMINAR permanentemente sus fotos de Cloudflare R2?"
      );
      if (!confirmed) return;
    }

    setBusyId(reportId);
    setErrorMsg(null);
    setFeedbackBanner(null);

    try {
      const res = await fetch(`/api/admin/reports/${reportId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason: reason || undefined }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      setReports((prev) => prev.filter((r) => r.id !== reportId));
      setFeedbackBanner(
        action === "approve"
          ? "Reporte aprobado y publicado en el mapa."
          : "Reporte rechazado y fotos eliminadas permanentemente de R2."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "No se pudo completar la acción."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleArcoDelete = async (reportId: string) => {
    if (busyId) return;
    const reason = window.prompt(
      "Motivo del retiro definitivo (ARCO — Ley N.° 29733). Se borrarán fotos en R2 y registro en Supabase:",
      "Solicitud ARCO recibida en cix.labperu@gmail.com"
    );
    if (reason === null) return;

    setBusyId(reportId);
    setErrorMsg(null);
    setFeedbackBanner(null);

    try {
      const res = await fetch(`/api/admin/reports/${reportId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      setReports((prev) => prev.filter((r) => r.id !== reportId));
      setFeedbackBanner(
        "Eliminación ARCO completada en Cloudflare R2 y Supabase (registrada en auditoría)."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "No se pudo eliminar el reporte."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSignOut = async () => {
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
    router.replace("/admin/login");
    router.refresh();
  };

  return (
    <div className="min-h-full bg-slate-100 pb-12">
      <header className="sticky top-0 z-20 bg-[#a1fcff]/92 backdrop-blur-xl border-b border-white/70 px-4 py-3">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/80 text-[12.5px] font-semibold text-slate-900 hover:bg-white"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Mapa</span>
            </Link>
            <div>
              <h1 className="type-heading text-[18px] font-bold text-slate-950 leading-tight">
                Moderación — FEN Lambayeque
              </h1>
              <p className="text-[11.5px] font-medium text-slate-700">
                {adminEmail}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadReports(activeStatus)}
              disabled={isLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/80 text-[12.5px] font-semibold text-slate-900 hover:bg-white disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`}
              />
              <span>Actualizar</span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-900 text-white text-[12.5px] font-semibold hover:bg-slate-800"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Salir</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 pt-5 space-y-4">
        {/* Filtros de estado + búsqueda para ARCO */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="inline-grid grid-cols-3 bg-white rounded-full p-1 shadow-xs border border-slate-200/80">
            {STATUS_TABS.map((tab) => {
              const active = activeStatus === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveStatus(tab.id)}
                  className={`px-4 py-1.5 rounded-full text-[13px] font-bold transition-colors ${
                    active
                      ? "bg-[#a1fcff] text-slate-950 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="h-[40px] sm:w-[270px] rounded-full bg-white border border-slate-200/90 px-3.5 flex items-center gap-2">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar @autor, distrito o ID..."
              className="w-full bg-transparent text-[16px] sm:text-[13px] text-slate-900 placeholder:text-slate-400 outline-none select-text"
            />
          </div>
        </div>

        {feedbackBanner && (
          <div
            role="status"
            className="rounded-[18px] bg-emerald-50 border border-emerald-200 px-4 py-3 text-[13px] font-medium text-emerald-900"
          >
            {feedbackBanner}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[18px] bg-rose-50 border border-rose-200 px-4 py-3 text-[13px] font-medium text-rose-800"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {isLoading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-600">
            <Loader2 className="w-6 h-6 animate-spin text-cyan-700" />
            <p className="text-[13px] font-medium">Cargando reportes...</p>
          </div>
        ) : filteredReports.length === 0 ? (
          <div className="bg-white rounded-[24px] border border-slate-200/80 p-10 text-center space-y-1">
            <p className="text-[15px] font-bold text-slate-900">
              No hay reportes en &ldquo;{STATUS_TABS.find((t) => t.id === activeStatus)?.label}&rdquo;
            </p>
            <p className="text-[13px] font-light text-slate-600">
              Cuando los ciudadanos envíen nuevas evidencias aparecerán aquí para revisión.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredReports.map((report) => {
              const meta = SEVERITY_META[report.nivel];
              const [lng, lat] = report.coordinates;
              const isBusy = busyId === report.id;

              return (
                <article
                  key={report.id}
                  className="bg-white rounded-[24px] border border-slate-200/85 shadow-xs p-4 space-y-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-bold text-slate-950">
                          {report.distritoNombre}
                        </span>
                        <span
                          className="px-2.5 py-0.5 rounded-full text-[11.5px] font-bold text-slate-950"
                          style={{ backgroundColor: meta.pillBg }}
                        >
                          Nivel: {meta.label}
                        </span>
                        <span className="text-[12.5px] font-semibold text-slate-700">
                          Evento: {report.fechaEvento}
                        </span>
                      </div>
                      <p className="text-[12.5px] text-slate-600">
                        Autor: <strong className="text-slate-900">{report.autor}</strong>{" "}
                        · Enviado:{" "}
                        {new Date(report.createdAt).toLocaleString("es-PE", {
                          timeZone: "America/Lima",
                        })}
                      </p>
                      <p className="text-[11.5px] font-mono text-slate-500">
                        ID: {report.id}
                      </p>
                    </div>

                    <a
                      href={`https://www.google.com/maps?q=${lat},${lng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-[12px] font-semibold text-slate-800"
                    >
                      <MapPin className="w-3.5 h-3.5 text-rose-500" />
                      <span>
                        {lat.toFixed(4)}, {lng.toFixed(4)}
                      </span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {/* Fotos adjuntas */}
                  {report.fotos.length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {report.fotos.map((photo, idx) => (
                        <button
                          key={`${report.id}-${idx}`}
                          type="button"
                          onClick={() => setLightboxUrl(photo.url)}
                          className="relative aspect-[4/3] rounded-[16px] overflow-hidden bg-slate-100 border border-slate-200 group"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={photo.url}
                            alt={`Evidencia ${idx + 1} de ${report.distritoNombre}`}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                          />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12px] italic text-slate-500">
                      Sin fotografías almacenadas (eliminadas de R2).
                    </p>
                  )}

                  {report.rejectionReason && (
                    <p className="text-[12px] text-rose-700 bg-rose-50 rounded-[12px] px-3 py-1.5">
                      Motivo de rechazo: {report.rejectionReason}
                    </p>
                  )}

                  {/* Acciones */}
                  <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    {activeStatus === "pendiente" ? (
                      <>
                        <input
                          type="text"
                          value={rejectReasons[report.id] ?? ""}
                          onChange={(e) =>
                            setRejectReasons((prev) => ({
                              ...prev,
                              [report.id]: e.target.value,
                            }))
                          }
                          maxLength={250}
                          placeholder="Motivo opcional si rechazas (ej. rostro visible / fecha falsa)"
                          className="flex-1 h-[38px] rounded-full bg-slate-100 px-3.5 text-[16px] sm:text-[12.5px] text-slate-900 placeholder:text-slate-400 outline-none select-text"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleModerate(report.id, "approve")}
                            className="inline-flex items-center gap-1.5 h-[38px] px-4 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-bold disabled:opacity-60"
                          >
                            {isBusy ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Check className="w-4 h-4" />
                            )}
                            <span>Aprobar</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleModerate(report.id, "reject")}
                            className="inline-flex items-center gap-1.5 h-[38px] px-4 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[13px] font-bold disabled:opacity-60"
                          >
                            <X className="w-4 h-4" />
                            <span>Rechazar y borrar fotos</span>
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="w-full flex items-center justify-between gap-2">
                        <span className="text-[12px] text-slate-500">
                          {report.reviewedAt
                            ? `Revisado: ${new Date(report.reviewedAt).toLocaleString("es-PE", { timeZone: "America/Lima" })}`
                            : ""}
                        </span>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleArcoDelete(report.id)}
                          className="inline-flex items-center gap-1.5 h-[36px] px-3.5 rounded-full bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[12.5px] font-bold disabled:opacity-60"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                          <span>Eliminar definitivo (ARCO)</span>
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {/* Lightbox simple para revisar rostros/placas en detalle */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxUrl}
            alt="Vista ampliada de evidencia"
            className="max-h-[90dvh] max-w-[95vw] rounded-[18px] object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}
