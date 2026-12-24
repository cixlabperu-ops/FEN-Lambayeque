"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[FEN Lambayeque] Error crítico global:", error);
  }, [error]);

  return (
    <html lang="es">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#a1fcff",
          fontFamily:
            '"Poppins", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          padding: "20px",
          color: "#0f172a",
        }}
      >
        <div
          role="alert"
          style={{
            maxWidth: "360px",
            width: "100%",
            borderRadius: "28px",
            background: "rgba(255, 255, 255, 0.9)",
            border: "1px solid rgba(255, 255, 255, 0.95)",
            boxShadow: "0 20px 50px rgba(15, 23, 42, 0.16)",
            padding: "24px",
            textAlign: "center",
          }}
        >
          <h1 style={{ fontSize: "19px", fontWeight: 700, margin: "0 0 8px" }}>
            No se pudo cargar la aplicación
          </h1>
          <p
            style={{
              fontSize: "13px",
              lineHeight: 1.5,
              color: "#334155",
              margin: "0 0 18px",
            }}
          >
            Ocurrió un error inesperado al iniciar FEN Lambayeque. Vuelve a
            intentarlo en unos segundos.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              width: "100%",
              height: "44px",
              borderRadius: "9999px",
              border: "1px solid rgba(255,255,255,0.9)",
              backgroundColor: "#a1fcff",
              color: "#0f172a",
              fontSize: "14px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            Recargar aplicación
          </button>
        </div>
      </body>
    </html>
  );
}
