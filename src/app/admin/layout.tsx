import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Moderación — FEN Lambayeque",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function AdminLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="h-[100dvh] w-screen overflow-y-auto bg-slate-100 text-slate-900">
      {children}
    </div>
  );
}
