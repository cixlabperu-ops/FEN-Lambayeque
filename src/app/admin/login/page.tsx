"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertCircle, ArrowLeft, Loader2, Lock, Mail, ShieldCheck } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setErrorMsg(null);
    setIsLoading(true);

    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });

      if (error) {
        setErrorMsg("Credenciales incorrectas o cuenta no verificada.");
        return;
      }

      router.replace("/admin");
      router.refresh();
    } catch (err) {
      console.error("[AdminLogin] Error iniciando sesión:", err);
      setErrorMsg(
        "No se pudo conectar con Supabase Auth. Verifica las variables de entorno."
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main className="min-h-[100dvh] w-full bg-[#a1fcff] flex items-center justify-center p-5">
      <div className="liquid-glass-card rounded-[30px] max-w-[390px] w-full p-6 space-y-5">
        <div className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-slate-700 hover:text-slate-950"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Volver al mapa</span>
          </Link>
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-900/8 text-[11px] font-semibold text-slate-800">
            <ShieldCheck className="w-3.5 h-3.5 text-cyan-800" />
            Privado
          </span>
        </div>

        <div>
          <h1 className="type-heading text-[22px] font-bold text-slate-950">
            Panel de Moderación
          </h1>
          <p className="text-[13px] font-light text-slate-700 mt-1">
            Acceso exclusivo para moderación de reportes y atención de solicitudes ARCO (FEN Lambayeque).
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="space-y-1">
            <label
              htmlFor="admin-email"
              className="text-[12px] font-semibold text-slate-800 px-1"
            >
              Correo autorizado
            </label>
            <div className="h-[44px] rounded-full liquid-glass-well px-3.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-cyan-500/60">
              <Mail className="w-4 h-4 text-slate-500 shrink-0" />
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="email"
                placeholder="correo@ejemplo.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-transparent text-[16px] sm:text-[13.5px] font-medium text-slate-900 outline-none select-text"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="admin-password"
              className="text-[12px] font-semibold text-slate-800 px-1"
            >
              Contraseña
            </label>
            <div className="h-[44px] rounded-full liquid-glass-well px-3.5 flex items-center gap-2 focus-within:ring-2 focus-within:ring-cyan-500/60">
              <Lock className="w-4 h-4 text-slate-500 shrink-0" />
              <input
                id="admin-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-transparent text-[16px] sm:text-[13.5px] font-medium text-slate-900 outline-none select-text"
              />
            </div>
          </div>

          {errorMsg && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-[16px] bg-rose-50/90 border border-rose-200 px-3 py-2 text-[12px] font-medium text-rose-700"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </p>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full h-[46px] rounded-full liquid-glass-send liquid-press flex items-center justify-center gap-2 text-[14.5px] font-bold text-slate-950 disabled:opacity-65"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Verificando...</span>
              </>
            ) : (
              <span>Ingresar a moderación</span>
            )}
          </button>
        </form>
      </div>
    </main>
  );
}
