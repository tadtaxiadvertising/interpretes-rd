import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Headphones } from "lucide-react";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { CandidateHighlights } from "@/components/recruitment/CandidateHighlights";
import RecruitmentFunnel from "@/components/recruitment/RecruitmentFunnel";

export const metadata: Metadata = {
  title: "Postúlate como intérprete remoto | Intérpretes RD",
  description: "Completa tu postulación para interpretación remota por teléfono o video. Conoce los requisitos y sigue tu candidatura en línea.",
  alternates: { canonical: "/postular" },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    locale: "es_DO",
    siteName: "Intérpretes RD",
    title: "Postúlate como intérprete remoto | Intérpretes RD",
    description: "Consulta los requisitos y completa tu postulación en línea.",
    url: "/postular",
    images: [{ url: "/interpretes-rd-logo.webp", alt: "Intérpretes RD" }],
  },
};

export default function PostularPage() {
  return (
    <div className="theme-postular min-h-screen bg-[#07111f] text-slate-100">
      <header className="theme-public border-b border-white/10 bg-[#07111f]">
        <nav aria-label="Navegación principal" className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-8">
          <Link href="/" className="flex items-center gap-3" aria-label="Intérpretes RD, volver al inicio">
            <Image src="/interpretes-rd-logo.webp" alt="" width={44} height={44} className="rounded-xl bg-white p-1" />
            <span className="text-sm font-bold text-white">INTÉRPRETES RD</span>
          </Link>
          <div className="flex items-center gap-3">
            <ThemeSwitcher />
            <Link href="/login" className="rounded-lg px-2 py-3 text-sm font-semibold text-slate-200 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">Ya tengo una cuenta</Link>
          </div>
        </nav>
      </header>
      <main className="mx-auto max-w-7xl px-5 pb-16 pt-8 sm:px-8 sm:pt-14">
        <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] lg:gap-10">
          <aside className="theme-public space-y-5">
            <p className="inline-flex items-center gap-2 rounded-full border border-[#8ab4ff]/25 bg-[#1764bf]/10 px-3 py-2 text-xs font-semibold text-[var(--theme-public-accent)]"><Headphones size={16} aria-hidden="true" /> INTERPRETACIÓN REMOTA</p>
            <h1 className="text-4xl font-extrabold leading-tight tracking-tight text-white sm:text-5xl">Tu futuro como intérprete <span className="text-[var(--theme-public-accent)]">empieza aquí.</span></h1>
            <p className="text-base leading-7 text-slate-300">Completa tu perfil para postularte a oportunidades de interpretación por teléfono o video. Te indicaremos qué hacer en cada etapa.</p>
            <a href="#formulario" className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#1764bf] px-5 py-3 font-bold text-white hover:bg-[#1554a8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8ab4ff] lg:hidden">Ir a mi postulación <ArrowRight size={18} aria-hidden="true" /></a>
            <details className="rounded-2xl border border-white/10 bg-[#0b1928] p-5 lg:hidden">
              <summary className="cursor-pointer font-bold text-white">¿Qué necesito para postularme?</summary>
              <ul className="mt-3 space-y-2 text-sm leading-6 text-slate-300"><li>Datos de contacto y provincia.</li><li>Nivel de inglés y velocidad de descarga (Mbps).</li><li>Enlace HTTPS a tu certificado EFSET.</li></ul>
            </details>
            <div className="hidden rounded-2xl border border-white/10 bg-[#0b1928] p-5 lg:block">
              <h2 className="font-bold text-white">Ten a mano estos datos</h2>
              <ul className="mt-4 space-y-3 text-sm leading-6 text-slate-300">
                {["Datos de contacto y provincia", "Nivel de inglés", "Velocidad de descarga de internet (Mbps)", "Enlace HTTPS a tu certificado EFSET"].map((item) => <li key={item} className="flex items-start gap-2"><CheckCircle2 size={17} aria-hidden="true" className="mt-1 shrink-0 text-[var(--theme-public-accent)]" />{item}</li>)}
              </ul>
              <p className="mt-4 text-sm leading-6 text-slate-400">¿Ya te postulaste? Entra con el mismo correo para continuar tu proceso.</p>
            </div>
          </aside>
          <section id="formulario" aria-label="Formulario de postulación" className="min-w-0 scroll-mt-6">
            <RecruitmentFunnel />
          </section>
        </div>
        <div className="theme-public mt-10 sm:mt-14"><CandidateHighlights /></div>
      </main>
    </div>
  );
}
