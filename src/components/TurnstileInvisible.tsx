"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          execution?: "render" | "execute";
          appearance?: "always" | "execute" | "interaction-only";
          callback?: (token: string) => void;
          "error-callback"?: (errorCode?: string | number) => void;
          "expired-callback"?: () => void;
        }
      ) => string;
      execute: (widgetId: string) => void;
      reset: (widgetId: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

export interface TurnstileExecuteResult {
  token: string | null;
  errorCode?: string;
}

export interface TurnstileInvisibleHandle {
  execute: () => Promise<TurnstileExecuteResult>;
  reset: () => void;
}

const SCRIPT_ID = "cf-turnstile-api-script";

function loadTurnstileScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("Turnstile load error")),
        { once: true }
      );
      return;
    }

    const script = document.createElement("script");
    script.id = SCRIPT_ID;
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error("No se pudo cargar Cloudflare Turnstile."));
    document.head.appendChild(script);
  });
}

/**
 * Widget de Cloudflare Turnstile en modo Invisible.
 * Usa execution="render" + appearance="interaction-only" para resolver el reto
 * silenciosamente mientras el usuario llena el formulario (0 ms al tocar Enviar),
 * evitando la condición de carrera de reset() + execute().
 */
const TurnstileInvisible = forwardRef<TurnstileInvisibleHandle>(
  function TurnstileInvisible(_props, ref) {
    const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ?? "";
    const containerRef = useRef<HTMLDivElement | null>(null);
    const widgetIdRef = useRef<string | null>(null);
    const latestTokenRef = useRef<string | null>(null);
    const latestErrorCodeRef = useRef<string | undefined>(undefined);
    const pendingResolverRef = useRef<{
      resolve: (res: TurnstileExecuteResult) => void;
      timer: ReturnType<typeof setTimeout>;
    } | null>(null);

    const resolvePending = (result: TurnstileExecuteResult) => {
      if (pendingResolverRef.current) {
        clearTimeout(pendingResolverRef.current.timer);
        pendingResolverRef.current.resolve(result);
        pendingResolverRef.current = null;
      }
    };

    useEffect(() => {
      if (!siteKey) return;
      let cancelled = false;

      loadTurnstileScript()
        .then(() => {
          if (cancelled || !containerRef.current || !window.turnstile) return;
          if (widgetIdRef.current) return;

          widgetIdRef.current = window.turnstile.render(containerRef.current, {
            sitekey: siteKey,
            execution: "render",
            appearance: "interaction-only",
            callback: (token: string) => {
              latestTokenRef.current = token;
              latestErrorCodeRef.current = undefined;
              resolvePending({ token });
            },
            "error-callback": (errorCode?: string | number) => {
              const codeStr =
                errorCode !== undefined ? String(errorCode) : "unknown";
              latestTokenRef.current = null;
              latestErrorCodeRef.current = codeStr;
              console.warn("[Turnstile] Error del widget, código:", codeStr);
              resolvePending({ token: null, errorCode: codeStr });
            },
            "expired-callback": () => {
              latestTokenRef.current = null;
              if (widgetIdRef.current && window.turnstile) {
                try {
                  window.turnstile.reset(widgetIdRef.current);
                } catch {
                  // Ignorar
                }
              }
            },
          });
        })
        .catch((err) => {
          latestErrorCodeRef.current = "script_load_failed";
          console.warn("[TurnstileInvisible] Error cargando script:", err);
          resolvePending({ token: null, errorCode: "script_load_failed" });
        });

      return () => {
        cancelled = true;
        resolvePending({ token: null, errorCode: "unmounted" });
        if (widgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.remove(widgetIdRef.current);
          } catch {
            // Ignorar si ya fue removido
          }
          widgetIdRef.current = null;
        }
      };
    }, [siteKey]);

    useImperativeHandle(
      ref,
      () => ({
        execute: () => {
          if (!siteKey) return Promise.resolve({ token: "" });

          // Si ya tenemos un token resuelto en segundo plano, entregarlo de inmediato
          if (latestTokenRef.current) {
            const token = latestTokenRef.current;
            latestTokenRef.current = null;
            return Promise.resolve({ token });
          }

          // Si Turnstile reportó error de dominio (ej. 110200 = localhost no autorizado), fallar rápido
          if (latestErrorCodeRef.current) {
            return Promise.resolve({
              token: null,
              errorCode: latestErrorCodeRef.current,
            });
          }

          return new Promise<TurnstileExecuteResult>((resolve) => {
            resolvePending({ token: null, errorCode: "superseded" });

            const timer = setTimeout(() => {
              pendingResolverRef.current = null;
              resolve({ token: null, errorCode: "timeout" });
            }, 8000);

            pendingResolverRef.current = { resolve, timer };
          });
        },
        reset: () => {
          latestTokenRef.current = null;
          latestErrorCodeRef.current = undefined;
          if (widgetIdRef.current && window.turnstile) {
            try {
              window.turnstile.reset(widgetIdRef.current);
            } catch {
              // Ignorar
            }
          }
        },
      }),
      [siteKey]
    );

    if (!siteKey) return null;
    return <div ref={containerRef} className="flex justify-center min-h-0" />;
  }
);

export default TurnstileInvisible;
