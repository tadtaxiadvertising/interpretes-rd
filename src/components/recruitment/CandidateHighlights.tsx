import { Users, Globe2, Clock3 } from "lucide-react";

// Historical business figures supplied by Intérpretes RD, not live platform counts.
const highlights = [
  { icon: Users, value: "+6,000", label: "Intérpretes", detail: "En los últimos 5 años" },
  { icon: Globe2, value: "+2,500", label: "Cuentas trabajadas", detail: "Trayectoria de la operación" },
  { icon: Clock3, value: "Mensuales", label: "Pagos", detail: "Según las condiciones de tu cuenta" },
];

export function CandidateHighlights() {
  return (
    <section aria-label="Trayectoria y pagos" className="rounded-3xl border border-white/10 bg-[#0b1928] p-5 sm:p-8">
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-3 sm:divide-x sm:divide-white/10">
        {highlights.map(({ icon: Icon, value, label, detail }) => (
          <div key={label} className="candidate-scroll-reveal flex min-w-0 flex-col gap-2 px-2 sm:px-5">
            <Icon aria-hidden="true" size={22} className="text-[var(--theme-public-accent)]" />
            <p className="text-3xl font-extrabold tracking-tight text-white sm:text-4xl">{value}</p>
            <p className="font-semibold text-slate-200">{label}</p>
            <p className="text-sm text-slate-400">{detail}</p>
          </div>
        ))}
      </div>
      <p className="mt-5 border-t border-white/10 pt-4 text-xs leading-5 text-slate-400">
        Cifras históricas informadas por Intérpretes RD; no representan el número de registros activos en el portal.
      </p>
    </section>
  );
}
