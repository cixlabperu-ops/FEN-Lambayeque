"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertCircle,
  Calendar,
  Camera,
  Droplet,
  Loader2,
  MapPin,
  Plus,
  Send,
  User,
  X,
} from "lucide-react";
import {
  FloodSeverity,
  SEVERITY_META,
  findNearestDistrict,
  formatDateDDMMYYYY,
  parseDDMMYYYY,
} from "@/data/mockGeoData";
import type { LegalSectionId } from "@/components/LegalInfoView";
import TurnstileInvisible, {
  type TurnstileInvisibleHandle,
} from "@/components/TurnstileInvisible";

interface ProcessedPhotoItem {
  id: string;
  previewUrl: string;
  blob: Blob;
}

interface ReportModalProps {
  coordinates: [number, number];
  onClose: () => void;
  onReposition: () => void;
  onOpenLegal: (section: LegalSectionId) => void;
  onSubmit: (payload: {
    autor: string;
    nivel: FloodSeverity;
    fechaEvento: string;
    photoBlobs: Blob[];
    turnstileToken: string;
  }) => Promise<void> | void;
}

const SEVERITY_ORDER: FloodSeverity[] = ["tobillo", "rodilla", "cintura"];
const MAX_PHOTOS = 3;
const MAX_AUTOR_LENGTH = 20;
const MAX_RAW_PHOTO_BYTES = 15 * 1024 * 1024; // 15 MB límite antes de re-codificar
const AUTOR_REGEX = /^[a-zA-Z0-9._]{2,20}$/;

const APPLE_SPRING = {
  type: "spring" as const,
  bounce: 0,
  duration: 0.36,
};

function formatDigitsToDate(rawDigits: string): string {
  const digits = rawDigits.replace(/\D/g, "").slice(0, 8);
  const dd = digits.slice(0, 2);
  const mm = digits.slice(2, 4);
  const yyyy = digits.slice(4, 8);

  if (digits.length === 0) return "";
  if (digits.length <= 2) return dd;
  if (digits.length <= 4) return `${dd}/${mm}`;
  return `${dd}/${mm}/${yyyy}`;
}

function normalizeHandle(raw: string): {
  cleaned: string;
  formatted?: string;
  isValid: boolean;
} {
  const cleaned = raw.trim().replace(/^@+/, "");
  const isValid = AUTOR_REGEX.test(cleaned);
  return {
    cleaned,
    formatted: isValid ? `@${cleaned}` : undefined,
    isValid,
  };
}

/**
 * Comprime y re-codifica obligatoriamente la foto a JPEG en <canvas>,
 * eliminando metadatos EXIF (GPS, modelo de celular, fecha de cámara).
 * Si el archivo no es una imagen válida o falla <canvas>, devuelve null.
 */
function compressImageStrippingExif(
  file: File
): Promise<ProcessedPhotoItem | null> {
  if (!file.type.startsWith("image/") || file.size > MAX_RAW_PHOTO_BYTES) {
    return Promise.resolve(null);
  }

  return new Promise<ProcessedPhotoItem | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 960;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(
            (blob) => {
              if (!blob || blob.size === 0) {
                resolve(null);
                return;
              }
              resolve({
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                previewUrl: URL.createObjectURL(blob),
                blob,
              });
            },
            "image/jpeg",
            0.78
          );
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

export default function ReportModal({
  coordinates,
  onClose,
  onReposition,
  onOpenLegal,
  onSubmit,
}: ReportModalProps) {
  const [lng, lat] = coordinates;
  const detectedDistrict = findNearestDistrict(lng, lat);

  const [dateDigits, setDateDigits] = useState<string>("");
  const [nivel, setNivel] = useState<FloodSeverity | null>(null);
  const [autorInput, setAutorInput] = useState("");
  const [photos, setPhotos] = useState<ProcessedPhotoItem[]>([]);
  const [isProcessingPhotos, setIsProcessingPhotos] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [isMorphing, setIsMorphing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [keyboardViewport, setKeyboardViewport] = useState<{
    top: number;
    height: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const turnstileRef = useRef<TurnstileInvisibleHandle | null>(null);
  const photosRef = useRef<ProcessedPhotoItem[]>([]);

  // Mantiene el modal 100% visible y sin descuadrarse cuando aparece el teclado virtual en iOS/Android
  useEffect(() => {
    if (typeof window === "undefined") return;
    const vv = window.visualViewport;
    if (!vv) return;

    const syncViewport = () => {
      const keyboardVisible = vv.height < window.innerHeight * 0.8;
      if (keyboardVisible) {
        setKeyboardViewport({
          top: Math.max(0, Math.round(vv.offsetTop)),
          height: Math.max(220, Math.round(vv.height)),
        });
      } else {
        setKeyboardViewport(null);
      }
    };

    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
    };
  }, []);

  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);

  useEffect(() => {
    return () => {
      photosRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  const formattedDate = formatDigitsToDate(dateDigits);
  const isDateValid = dateDigits.length === 8 && parseDDMMYYYY(formattedDate) !== null;
  const isLevelValid = nivel !== null;
  const isPhotosValid = photos.length > 0;
  const handleCheck = normalizeHandle(autorInput);
  const isAutorValid = handleCheck.isValid;
  const isBusy = isMorphing || isSubmitting || isProcessingPhotos;
  const canSubmit = isDateValid && isLevelValid && isPhotosValid && isAutorValid;

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const onlyDigits = e.target.value.replace(/\D/g, "").slice(0, 8);
    setDateDigits(onlyDigits);
  };

  const handleSetToday = () => {
    const todayStr = formatDateDDMMYYYY(new Date());
    setDateDigits(todayStr.replace(/\D/g, ""));
  };

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const remaining = MAX_PHOTOS - photos.length;
    if (remaining <= 0) return;

    setPhotoError(null);
    setSubmitError(null);
    setIsProcessingPhotos(true);

    try {
      const toProcess = Array.from(files).slice(0, remaining);
      const results = await Promise.all(
        toProcess.map((file) => compressImageStrippingExif(file))
      );
      const validCompressed = results.filter(
        (item): item is ProcessedPhotoItem => item !== null
      );
      const rejectedCount = results.length - validCompressed.length;

      if (rejectedCount > 0) {
        setPhotoError(
          rejectedCount === 1
            ? "No se pudo procesar 1 archivo. Usa fotos JPG, PNG o WebP (máx. 15 MB)."
            : `No se pudieron procesar ${rejectedCount} archivos. Usa fotos JPG, PNG o WebP (máx. 15 MB).`
        );
      }

      if (validCompressed.length > 0) {
        setPhotos((prev) => [...prev, ...validCompressed].slice(0, MAX_PHOTOS));
      }
    } finally {
      setIsProcessingPhotos(false);
      e.target.value = "";
    }
  };

  const handleRemovePhoto = (index: number) => {
    setPhotoError(null);
    setPhotos((prev) => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  };

  const handleSend = async () => {
    if (isBusy) return;
    setSubmitError(null);
    if (!canSubmit || !nivel || !handleCheck.formatted) {
      setAttemptedSubmit(true);
      return;
    }

    setIsSubmitting(true);

    try {
      const turnstileRes = (await turnstileRef.current?.execute()) ?? {
        token: "",
      };
      if (
        process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() &&
        !turnstileRes.token
      ) {
        const codeHint =
          turnstileRes.errorCode === "110200"
            ? " (Agrega 'localhost' a los hostnames de tu widget Cloudflare Turnstile)."
            : turnstileRes.errorCode
              ? ` (código: ${turnstileRes.errorCode})`
              : "";
        throw new Error(
          `No se pudo completar la verificación de seguridad. Intenta nuevamente.${codeHint}`
        );
      }

      await onSubmit({
        autor: handleCheck.formatted,
        nivel,
        fechaEvento: formattedDate,
        photoBlobs: photos.map((p) => p.blob),
        turnstileToken: turnstileRes.token ?? "",
      });
      setIsMorphing(true);
    } catch (err) {
      console.warn("[ReportModal] Error al enviar reporte:", err);
      turnstileRef.current?.reset();
      setIsMorphing(false);
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : "No se pudo enviar el reporte. Revisa tu conexión e intenta nuevamente."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      {/* Click outside closes modal (no X button — Image 2 global note) */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        onPointerDown={() => {
          if (!isBusy) onClose();
        }}
        aria-hidden="true"
        className="fixed inset-0 z-30 bg-slate-950/15 backdrop-blur-[2px]"
      />

      {/* Centered Liquid Glass Report Modal (adapts cleanly to mobile virtual keyboard) */}
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.92 }}
        animate={{
          opacity: isMorphing ? 0.12 : 1,
          y: isMorphing ? 26 : 0,
          scale: isMorphing ? 0.9 : 1,
        }}
        exit={{ opacity: 0, y: 20, scale: 0.92 }}
        transition={APPLE_SPRING}
        style={
          keyboardViewport
            ? {
                transformOrigin: "50% 100%",
                top: `${keyboardViewport.top + 8}px`,
                maxHeight: `${Math.max(200, keyboardViewport.height - 16)}px`,
              }
            : {
                transformOrigin: "50% 100%",
                bottom:
                  "calc(max(16px, env(safe-area-inset-bottom) + 10px) + 78px)",
              }
        }
        className={`fixed inset-x-4 max-w-[366px] mx-auto ${
          keyboardViewport ? "z-45 flex flex-col justify-end" : "z-35"
        }`}
      >
        <div
          style={
            keyboardViewport
              ? { maxHeight: `${Math.max(200, keyboardViewport.height - 16)}px` }
              : undefined
          }
          className={`liquid-glass-card rounded-[32px] px-4 py-4 overflow-y-auto no-scrollbar ${
            keyboardViewport ? "" : "max-h-[calc(100dvh-160px)]"
          }`}
        >
          {/* Header — Clean, no X button */}
          <h2 className="type-heading text-[20px] font-bold text-slate-950 px-1 mb-3.5">
            Reportar inundación
          </h2>

          <div className="space-y-3.5">
            {/* Row 1: Two side-by-side glass tiles (Ubicación marcada | Fecha del evento) — Image 3 */}
            <div className="grid grid-cols-2 gap-2.5">
              {/* Ubicación marcada */}
              <button
                type="button"
                onClick={onReposition}
                className="liquid-glass-well rounded-[18px] px-3 py-2.5 text-left liquid-press flex flex-col justify-between min-h-[68px]"
                title="Tocar para reajustar punto en el mapa"
              >
                <div className="flex items-center gap-1.5">
                  <MapPin
                    className="w-3.5 h-3.5 text-rose-500 shrink-0"
                    strokeWidth={2.4}
                  />
                  <span className="text-[12px] font-bold text-slate-900 leading-tight truncate">
                    Ubicación marcada
                  </span>
                </div>
                <div className="mt-1">
                  <p className="text-[11.5px] font-semibold text-slate-700 truncate">
                    {detectedDistrict.name}
                  </p>
                  <p className="text-[10px] font-mono text-slate-500 truncate">
                    {lat.toFixed(4)}, {lng.toFixed(4)}
                  </p>
                </div>
              </button>

              {/* Fecha del evento (solo números con "/" automático + botón rápido HOY) */}
              <div
                className={`liquid-glass-well rounded-[18px] px-3 py-2.5 flex flex-col justify-between min-h-[68px] transition-all ${
                  attemptedSubmit && !isDateValid
                    ? "ring-2 ring-rose-500/75 bg-rose-50/50"
                    : "focus-within:ring-2 focus-within:ring-cyan-400/65"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="fecha-evento-input"
                    className="flex items-center gap-1 text-[12px] font-bold text-slate-900 leading-tight truncate"
                  >
                    <Calendar
                      className="w-3.5 h-3.5 text-slate-600 shrink-0"
                      strokeWidth={2.2}
                    />
                    <span className="truncate">Fecha</span>
                  </label>
                  <button
                    type="button"
                    onClick={handleSetToday}
                    className="px-2 py-0.5 rounded-full liquid-glass-cyan liquid-press text-[10px] font-extrabold text-slate-950 tracking-wide shrink-0"
                  >
                    HOY
                  </button>
                </div>
                <input
                  id="fecha-evento-input"
                  type="text"
                  inputMode="numeric"
                  value={formattedDate}
                  onChange={handleDateChange}
                  placeholder="__/__/____"
                  maxLength={10}
                  aria-label="Fecha del evento en formato día mes año"
                  className="w-full mt-1 bg-transparent text-[16px] leading-tight font-bold font-mono text-slate-900 placeholder:text-slate-400 outline-none select-text tracking-tighter"
                />
              </div>
            </div>

            {/* Row 2: Nivel del agua (3 horizontal pills, SIN ICONOS, selección única) */}
            <div>
              <div className="flex items-center justify-between px-0.5 mb-2">
                <p className="text-[13px] font-medium text-slate-900">
                  Nivel del agua
                </p>
              </div>

              <div
                className={`grid grid-cols-3 gap-2 rounded-full transition-all ${
                  attemptedSubmit && !isLevelValid
                    ? "ring-2 ring-rose-500/75 p-1"
                    : ""
                }`}
              >
                {SEVERITY_ORDER.map((key) => {
                  const meta = SEVERITY_META[key];
                  const isSelected = nivel === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setNivel(key)}
                      aria-pressed={isSelected}
                      style={{
                        backgroundColor: isSelected
                          ? meta.pillActiveBg
                          : meta.pillBg,
                        boxShadow: isSelected
                          ? `inset 0 1.5px 1px rgba(255,255,255,0.88), 0 0 0 2px #0f172a, 0 6px 14px ${meta.ringColor}`
                          : "inset 0 1px 1px rgba(255,255,255,0.75)",
                      }}
                      className="h-[38px] rounded-full px-2 flex items-center justify-center liquid-press border border-white/75 transition-all"
                    >
                      <span className="text-[13px] font-bold text-slate-950">
                        {meta.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Row 3: Evidencia (requerida, 1 a 3 fotos) */}
            <div>
              <p className="text-[13px] font-medium text-slate-900 px-0.5 mb-1.5">
                Evidencia
              </p>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleFilesSelected}
                className="hidden"
              />

              {photos.length === 0 ? (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={`w-full h-[96px] rounded-[20px] liquid-glass-well hover:bg-white/75 border-[1.5px] border-dashed liquid-press flex flex-col items-center justify-center gap-1 transition-all ${
                    attemptedSubmit && !isPhotosValid
                      ? "border-rose-500/80 ring-2 ring-rose-500/60 bg-rose-50/45"
                      : "border-slate-400/50"
                  }`}
                >
                  <Camera className="w-6 h-6 text-slate-600" strokeWidth={1.9} />
                  <span className="text-[13.5px] font-medium text-slate-800">
                    Agregar foto
                  </span>
                  <span className="type-caption text-[11px] font-light text-slate-500">
                    Hasta 3 fotos · Se publicará tras revisión
                  </span>
                </button>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-[11.5px] font-semibold text-slate-600">
                      {photos.length} de {MAX_PHOTOS} fotos
                    </span>
                    {photos.length < MAX_PHOTOS && (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="text-[11.5px] font-bold text-cyan-700 flex items-center gap-0.5 liquid-press"
                      >
                        <Plus className="w-3.5 h-3.5" strokeWidth={2.5} />
                        Agregar otra
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {photos.map((photo, idx) => (
                      <div
                        key={photo.id}
                        className="relative aspect-square rounded-[16px] overflow-hidden shadow-sm bg-slate-200"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photo.previewUrl}
                          alt={`Foto adjunta ${idx + 1}`}
                          className="w-full h-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemovePhoto(idx)}
                          aria-label={`Quitar foto ${idx + 1}`}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-slate-950/70 text-white flex items-center justify-center liquid-press"
                        >
                          <X className="w-3 h-3" strokeWidth={2.6} />
                        </button>
                      </div>
                    ))}
                    {photos.length < MAX_PHOTOS && (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        aria-label="Agregar más fotos"
                        className="aspect-square rounded-[16px] liquid-glass-well border border-dashed border-slate-400/55 flex flex-col items-center justify-center gap-0.5 text-slate-600 liquid-press"
                      >
                        <Camera className="w-5 h-5" strokeWidth={1.9} />
                        <span className="text-[10px] font-bold">
                          +{MAX_PHOTOS - photos.length}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {isProcessingPhotos && (
                <p
                  role="status"
                  className="flex items-center gap-1.5 text-[11.5px] font-medium text-cyan-800 px-1 mt-1.5"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>Optimizando foto y eliminando metadatos...</span>
                </p>
              )}

              {photoError && (
                <p
                  role="alert"
                  className="flex items-start gap-1.5 text-[11.5px] font-medium text-rose-600 px-1 mt-1.5 leading-snug"
                >
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{photoError}</span>
                </p>
              )}
            </div>

            {/* Row 4: Autor de la foto (siempre guarda con '@') */}
            <div className="space-y-1">
              <div
                className={`h-[40px] rounded-full liquid-glass-well px-3.5 flex items-center gap-2 transition-all ${
                  attemptedSubmit && !isAutorValid
                    ? "ring-2 ring-rose-500/75 bg-rose-50/50"
                    : "focus-within:ring-2 focus-within:ring-cyan-400/60"
                }`}
              >
                <User className="w-4 h-4 text-slate-500 shrink-0" strokeWidth={2} />
                <input
                  type="text"
                  value={autorInput}
                  onChange={(e) => {
                    const sanitized = e.target.value
                      .replace(/^@+/, "")
                      .replace(/[^a-zA-Z0-9._]/g, "")
                      .slice(0, MAX_AUTOR_LENGTH);
                    setAutorInput(sanitized);
                  }}
                  maxLength={MAX_AUTOR_LENGTH}
                  autoComplete="username"
                  placeholder="Autor de la foto (ej. juan_perez)"
                  aria-label="Autor de la foto"
                  aria-invalid={attemptedSubmit && !isAutorValid}
                  className="w-full bg-transparent text-[16px] leading-tight font-light text-slate-900 placeholder:text-slate-500 outline-none select-text"
                />
              </div>
              {attemptedSubmit && !isAutorValid && (
                <p className="text-[11px] font-medium text-rose-600 px-2">
                  Usa entre 2 y 20 caracteres (letras, números, punto o guion bajo).
                </p>
              )}
            </div>

            {/* Inline reminder if user taps Enviar while incomplete */}
            {attemptedSubmit && !canSubmit && (
              <p
                role="alert"
                className="text-[11.5px] font-medium text-rose-600 text-center -mt-1"
              >
                Completa todos los campos y adjunta al menos una foto para enviar.
              </p>
            )}

            {/* Resilient network/server submit error (preserves form inputs & photos) */}
            {submitError && (
              <p
                role="alert"
                className="flex items-start justify-center gap-1.5 text-[11.5px] font-medium text-rose-700 bg-rose-50/80 border border-rose-200/80 rounded-[14px] px-3 py-2 text-left leading-snug"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </p>
            )}

            {/* Cloudflare Turnstile en modo Invisible */}
            <TurnstileInvisible ref={turnstileRef} />

            {/* Row 5: Full-width #a1fcff "Enviar" pill that morphs into a falling water droplet */}
            <div className="space-y-2 pt-0.5">
              <div className="flex justify-center">
                <motion.button
                  type="button"
                  onClick={handleSend}
                  disabled={isBusy}
                  animate={
                    isMorphing
                      ? { width: 52, height: 52, y: [0, -6, 18] }
                      : { width: "100%", height: 46, y: 0 }
                  }
                  transition={{ duration: 0.25, ease: [0.32, 0.72, 0, 1] }}
                  className={`rounded-full liquid-press flex items-center justify-center gap-2 font-bold text-[15px] overflow-hidden ${
                    canSubmit
                      ? "liquid-glass-send text-slate-950"
                      : "liquid-glass-send text-slate-900/75 opacity-65"
                  }`}
                >
                  {isMorphing ? (
                    <Droplet
                      className="w-6 h-6 text-slate-950 fill-white/80 shrink-0"
                      strokeWidth={2}
                    />
                  ) : isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" strokeWidth={2.4} />
                      <span>Enviando...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4 shrink-0" strokeWidth={2.3} />
                      <span>Enviar</span>
                    </>
                  )}
                </motion.button>
              </div>

              {/* Línea discreta legal sin checkbox */}
              <p className="text-[10.8px] font-light text-slate-600 text-center leading-snug px-1">
                Al enviar, confirmas que la foto es real y aceptas nuestros{" "}
                <button
                  type="button"
                  onClick={() => onOpenLegal("terminos")}
                  className="font-medium text-slate-900 underline underline-offset-2 hover:text-cyan-800"
                >
                  Términos
                </button>{" "}
                y{" "}
                <button
                  type="button"
                  onClick={() => onOpenLegal("privacidad")}
                  className="font-medium text-slate-900 underline underline-offset-2 hover:text-cyan-800"
                >
                  Privacidad
                </button>
                .
              </p>
            </div>
          </div>
        </div>
      </motion.div>
    </>
  );
}
