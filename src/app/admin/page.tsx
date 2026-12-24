import { redirect } from "next/navigation";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { AdminAuthError, requireAdminUser } from "@/lib/supabase/server";
import ModerationPanel from "@/components/admin/ModerationPanel";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  try {
    const admin = await requireAdminUser();
    return <ModerationPanel adminEmail={admin.email} />;
  } catch (err) {
    if (err instanceof AdminAuthError && err.status === 401) {
      redirect("/admin/login");
    }

    const message =
      err instanceof Error
        ? err.message
        : "No tienes permisos para acceder al panel de moderación.";

    return (
      <main className="min-h-[100dvh] w-full bg-[#a1fcff] flex items-center justify-center p-5">
        <div className="liquid-glass-card rounded-[28px] max-w-[380px] w-full p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/15 text-rose-700 mx-auto flex items-center justify-center">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="type-heading text-[18px] font-bold text-slate-950">
              Acceso denegado
            </h1>
            <p className="text-[13px] font-light text-slate-700">{message}</p>
          </div>
          <div className="flex items-center justify-center gap-2.5">
            <Link
              href="/admin/login"
              className="px-4 py-2 rounded-full liquid-glass-send text-[13px] font-bold text-slate-950"
            >
              Cambiar cuenta
            </Link>
            <Link
              href="/"
              className="px-4 py-2 rounded-full bg-white/80 text-[13px] font-semibold text-slate-800"
            >
              Ir al mapa
            </Link>
          </div>
        </div>
      </main>
    );
  }
}
