import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FEN Lambayeque — Mapa de Inundaciones",
  description:
    "Visualización interactiva de zonas propensas a inundaciones, histórico 2017, monitoreo SENAMHI y reportes ciudadanos en la región Lambayeque, Perú.",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "FEN Lambayeque",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#a1fcff",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="antialiased overflow-hidden bg-slate-100 text-slate-900">
        {children}
      </body>
    </html>
  );
}
