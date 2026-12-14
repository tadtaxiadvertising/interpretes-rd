import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { CandidateHighlights } from "@/components/recruitment/CandidateHighlights";
import { ArrowRight, CheckCircle2, ClipboardCheck, Globe2, Headphones, ShieldCheck, Users, Clock3, Mic, Phone, Video } from "lucide-react";
import { redirect } from "next/navigation";
import { resolveCurrentIdentity, resolveDestination } from "@/lib/identity/resolve-user";
import { getLandingStats } from "@/lib/stats/landing-stats";

export const metadata: Metadata = {
  title: "Intérprete remoto en República Dominicana | Intérpretes RD",
  description: "Conoce oportunidades de interpretación remota por teléfono (OPI) y video (VRI). Consulta los requisitos y postúlate en línea desde República Dominicana.",
  alternates: { canonical: "/" },
  robots: { index: true, follow: true },
  openGraph: {
    type: "website",
    locale: "es_DO",
    siteName: "Intérpretes RD",
    title: "Tu inglés puede abrirte nuevas oportunidades | Intérpretes RD",
    description: "Conoce el proceso de selección para interpretación remota y postúlate en línea.",
    url: "/",
    images: [{ url: "/interpretes-rd-logo.webp", alt: "Intérpretes RD" }],
  },
};

export const dynamic = "force-dynamic";

const numberFormatter = new Intl.NumberFormat("es-DO");
const primary = "min-h-12 min-w-0 max-w-full items-center justify-center gap-2 text-center rounded-xl bg-[#1764bf] px-6 py-3 font-bold text-white transition hover:bg-[#1554a8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8ab4ff]";
const secondary = "inline-flex min-h-12 items-center justify-center rounded-xl border border-white/15 px-5 py-3 font-semibold text-white transition hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8ab4ff]";
const stages = [
  { title: "Postúlate", detail: "Completa tus datos y comparte tu certificado de inglés.", icon: Users },
  { title: "Conoce el proceso", detail: "Revisa la inducción y sigue las instrucciones de tu cuenta.", icon: ClipboardCheck },
  { title: "Demuestra tus habilidades", detail: "Realiza tu simulación de interpretación (roleplay) cuando esté disponible.", icon: Headphones },
  { title: "Revisa tu resultado", detail: "Consulta el estado de tu candidatura y los próximos pasos.", icon: CheckCircle2 },
];
const questions = [
  ["¿Qué necesito para postularme?", "Tus datos de contacto, provincia, nivel de inglés, velocidad de descarga de internet y enlace HTTPS a tu certificado EFSET."],
  ["¿Cómo funciona la evaluación?", "Después de postularte, sigue las indicaciones de tu cuenta para completar la inducción y la simulación de interpretación."],
  ["¿Ya tengo una cuenta?", "Inicia sesión con el correo que usaste para postularte. No necesitas enviar otra solicitud."],
  ["¿Cuándo recibiré pagos?", "Los pagos son mensuales para quienes trabajen en una cuenta, de acuerdo con las condiciones aplicables. Postularte no garantiza contratación ni ingresos."],
];

export default async function RootPage() {
  const identity = await resolveCurrentIdentity();
  if (identity) redirect(resolveDestination(identity));
  const stats = await getLandingStats();

  return (
    <div className="theme-public w-full min-w-0 min-h-screen bg-[#07111f] text-slate-100">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-[#07111f]/90 backdrop-blur-lg">
        <nav aria-label="Navegación principal" className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
          <Link href="/" className="flex items-center gap-3" aria-label="Intérpretes RD, inicio">
            <Image src="/interpretes-rd-logo.webp" alt="" width={44} height={44} className="shrink-0 rounded-xl bg-white p-1" />
            <span className="text-sm font-bold text-white">INTÉRPRETES RD</span>
          </Link>
          <div className="hidden items-center gap-6 text-sm font-medium text-slate-300 lg:flex">
            <a href="#impacto">Nuestra trayectoria</a><a href="#postulacion">Cómo aplicar</a><a href="#preguntas">Preguntas</a>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <ThemeSwitcher />
            <Link href="/login" className="rounded-xl px-3 py-3 text-sm font-semibold text-slate-200 hover:underline">Ingresar</Link>
            <Link href="/postular" className={primary + " hidden sm:inline-flex text-sm"}>Postularme <ArrowRight size={16} aria-hidden="true" /></Link>
          </div>
        </nav>
      </header>
      <main>
        <section className="relative isolate overflow-hidden">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_80%_20%,rgba(38,117,255,0.23),transparent_55%)]" />
          <div className="mx-auto grid w-full max-w-7xl grid-cols-1 items-center gap-10 px-5 py-14 sm:px-8 sm:py-20 lg:grid-cols-[1.1fr_0.9fr] lg:py-24">
            <div className="min-w-0">
              <p className="inline-flex max-w-full items-center gap-2 rounded-full border border-[#8ab4ff]/25 bg-[#1764bf]/10 px-3 py-2 text-sm font-semibold text-[var(--theme-public-accent)]"><Globe2 size={16} aria-hidden="true" /> Interpretación remota · República Dominicana</p>
              <h1 className="mt-6 max-w-3xl text-4xl font-extrabold leading-[1.08] tracking-tight text-white sm:text-6xl lg:text-7xl">Tu inglés puede abrirte <span className="text-[var(--theme-public-accent)]">nuevas oportunidades.</span></h1>
              <p className="mt-5 max-w-xl text-lg leading-8 text-slate-300">Postúlate para trabajar como intérprete remoto por teléfono o video. Completa tu perfil, demuestra tus habilidades y sigue tu proceso en línea.</p>
              <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                <Link href="/postular" className={primary + " inline-flex"}>Comenzar mi postulación <ArrowRight size={19} aria-hidden="true" /></Link>
                <Link href="/login" className={secondary}>Ya tengo una cuenta</Link>
              </div>
              <p className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-300"><span className="inline-flex items-center gap-2"><CheckCircle2 size={17} aria-hidden="true" className="text-[var(--theme-public-accent)]" /> Proceso en línea</span><span className="inline-flex items-center gap-2"><ShieldCheck size={17} aria-hidden="true" className="text-[var(--theme-public-accent)]" /> Seguimiento privado</span></p>
            </div>
            <div className="min-w-0 space-y-3">
              <div className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[#0d1b2b] p-5 shadow-2xl shadow-black/15 sm:p-7">
                <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_0%,rgba(38,117,255,0.20),transparent_65%)]" />
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--theme-public-accent)]">Tu camino profesional</span>
                  <span className="rounded-full border border-white/10 px-3 py-1 text-xs font-semibold text-slate-300">OPI · VRI</span>
                </div>
                <div className="relative mx-auto my-6 grid min-h-40 max-w-xs place-items-center sm:min-h-48" aria-hidden="true">
                  <div className="absolute h-36 w-36 rounded-full border border-[#8ab4ff]/20 sm:h-44 sm:w-44" />
                  <div className="absolute h-28 w-28 rounded-full border border-[#8ab4ff]/30 bg-[#1764bf]/10 sm:h-36 sm:w-36" />
                  <div className="relative flex h-24 w-24 items-center justify-center rounded-3xl bg-[#1764bf] text-[#ffffff] shadow-lg shadow-[#1764bf]/30 sm:h-28 sm:w-28">
                    <Headphones size={54} strokeWidth={1.5} />
                  </div>
                  <div className="absolute left-1 top-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-[#0b1928] text-[var(--theme-public-accent)] sm:left-2"><Globe2 size={24} /></div>
                  <div className="absolute bottom-3 right-1 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-[#0b1928] text-[var(--theme-public-accent)] sm:right-2"><Mic size={24} /></div>
                </div>
                <h2 className="text-center text-2xl font-bold tracking-tight text-white sm:text-3xl">De postulante a intérprete</h2>
                <p className="mt-2 text-center text-sm leading-6 text-slate-300">Conecta personas e idiomas a través de tus habilidades de comunicación.</p>
                <div className="mt-6 grid grid-cols-2 gap-3">
                  <div className="min-w-0 rounded-2xl border border-white/10 bg-[#0b1928] p-3 sm:p-4"><Phone size={22} aria-hidden="true" className="mb-2 text-[var(--theme-public-accent)]" /><p className="font-bold text-white">OPI</p><p className="mt-1 text-xs leading-5 text-slate-400">Por teléfono</p></div>
                  <div className="min-w-0 rounded-2xl border border-white/10 bg-[#0b1928] p-3 sm:p-4"><Video size={22} aria-hidden="true" className="mb-2 text-[var(--theme-public-accent)]" /><p className="font-bold text-white">VRI</p><p className="mt-1 text-xs leading-5 text-slate-400">Por video</p></div>
                </div>
              </div>
              <a href="#postulacion" className="flex min-h-14 items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0b1928] p-4 text-sm font-semibold text-slate-200 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8ab4ff]">
                <span className="min-w-0">Conoce las cuatro etapas de selección</span><ArrowRight className="shrink-0 text-[var(--theme-public-accent)]" size={20} aria-hidden="true" />
              </a>
            </div>
          </div>
        </section>
        <div id="impacto" className="mx-auto max-w-7xl scroll-mt-32 px-5 pb-12 sm:px-8 sm:pb-20">
          <CandidateHighlights />
          {stats && <div aria-label="Registros actuales de la plataforma" className="mt-4 flex min-w-0 flex-wrap gap-x-6 gap-y-2 text-sm text-slate-400"><span>Registros del portal:</span><span><strong className="text-slate-200">{numberFormatter.format(stats.interpreters)}</strong> intérpretes registrados</span><span><strong className="text-slate-200">{numberFormatter.format(stats.accountsWorked)}</strong> cuentas con producción en los últimos 5 años</span></div>}
        </div>
        <section id="plataforma" className="border-y border-white/10 bg-[#0b1928]">
          <div className="mx-auto max-w-7xl px-5 py-14 sm:px-8 sm:py-20">
            <h2 className="candidate-scroll-reveal max-w-2xl text-3xl font-bold tracking-tight text-white sm:text-4xl">Trabaja con tus habilidades. Avanza a tu ritmo.</h2>
            <div className="mt-7 grid grid-cols-1 gap-4 md:grid-cols-3">
              {[
                {icon: Headphones, title: "Interpretación remota", detail: "Oportunidades de interpretación por teléfono (OPI) y video (VRI)."},
                {icon: Clock3, title: "Pagos mensuales", detail: "Consulta las condiciones de la cuenta antes de comenzar a trabajar."},
                {icon: ShieldCheck, title: "Tu proceso, en un solo lugar", detail: "Accede a tu cuenta para consultar evaluaciones, avance y siguientes pasos."},
              ].map(({icon: Icon, title, detail}) => <article key={title} className="candidate-scroll-reveal rounded-2xl border border-white/10 bg-[#0d1b2b] p-6"><Icon size={27} aria-hidden="true" className="text-[var(--theme-public-accent)]" /><h3 className="mt-4 text-lg font-bold text-white">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-300">{detail}</p></article>)}
            </div>
          </div>
        </section>
        <section id="postulacion" className="mx-auto max-w-7xl scroll-mt-32 px-5 py-14 sm:px-8 sm:py-20">
          <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[0.8fr_1.2fr]">
            <div className="candidate-scroll-reveal"><p className="text-sm font-bold text-[var(--theme-public-accent)]">CÓMO APLICAR</p><h2 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">Cuatro pasos para empezar.</h2><p className="mt-4 leading-7 text-slate-300">Tu avance se guarda en tu cuenta para que puedas continuar sin volver a empezar.</p><Link href="/postular" className={primary + " inline-flex mt-6"}>Quiero postularme <ArrowRight size={18} aria-hidden="true" /></Link></div>
            <ol className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
              {stages.map(({title, detail}, i) => <li key={title} className="candidate-scroll-reveal rounded-2xl border border-white/10 bg-[#0b1928] p-5"><span className="text-xl font-bold text-[var(--theme-public-accent)]">0{i+1}</span><h3 className="mt-3 font-bold text-white">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-300">{detail}</p></li>)}
            </ol>
          </div>
        </section>
        <section id="preguntas" className="mx-auto max-w-4xl scroll-mt-32 px-5 pb-16 sm:px-8">
          <h2 className="mb-6 text-3xl font-bold text-white">Preguntas frecuentes</h2>
          <div className="space-y-3">{questions.map(([question, answer]) => <details key={question} className="rounded-2xl border border-white/10 bg-[#0b1928] p-5"><summary className="cursor-pointer font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-4">{question}</summary><p className="mt-3 leading-7 text-slate-300">{answer}</p></details>)}</div>
        </section>
        <section className="mx-auto max-w-7xl px-5 pb-16 sm:px-8">
          <div className="candidate-scroll-reveal min-w-0 rounded-3xl border border-white/10 bg-[#0d1b2b] px-4 py-12 text-center sm:px-12"><h2 className="text-3xl font-bold text-white sm:text-4xl">Empieza tu próximo capítulo.</h2><p className="mt-3 text-slate-300">Completa tu postulación y conoce los siguientes pasos.</p><Link href="/postular" className={primary + " inline-flex mt-6"}>Comenzar ahora <ArrowRight size={18} aria-hidden="true" /></Link></div>
        </section>
      </main>
      <footer className="border-t border-white/10"><div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-6 text-sm text-slate-400 sm:px-8"><span>© {new Date().getFullYear()} Intérpretes RD</span><Link href="/login" className="hover:underline">Acceso al portal</Link></div></footer>
    </div>
  );
}
