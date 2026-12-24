import type { NextConfig } from "next";
import path from "path";

const r2PublicOrigin = (() => {
  const raw = process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim();
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
})();

const pmtilesOrigin = (() => {
  const raw = process.env.NEXT_PUBLIC_PMTILES_URL?.trim();
  if (!raw) return "";
  try {
    return new URL(raw.replace(/^pmtiles:\/\//, "")).origin;
  } catch {
    return "";
  }
})();

const supabaseOrigin = (() => {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!raw) return "https://*.supabase.co";
  try {
    return new URL(raw).origin;
  } catch {
    return "https://*.supabase.co";
  }
})();

const extraMediaOrigins = Array.from(
  new Set([r2PublicOrigin, pmtilesOrigin, "https://*.r2.dev"].filter(Boolean))
).join(" ");

const cspDirectives = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${extraMediaOrigins} https://tiles.openfreemap.org`,
  "font-src 'self' data: https://tiles.openfreemap.org",
  `connect-src 'self' ${supabaseOrigin} ${extraMediaOrigins} https://tiles.openfreemap.org https://challenges.cloudflare.com`,
  "worker-src 'self' blob:",
  "child-src 'self' blob: https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  images: {
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "geolocation=(self), camera=(self), microphone=()",
          },
          { key: "Content-Security-Policy", value: cspDirectives },
        ],
      },
    ];
  },
};

export default nextConfig;
