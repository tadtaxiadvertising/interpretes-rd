"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  submitApplicationAction,
  getMyApplicationAction,
  acknowledgeInductionAction,
} from "@/app/actions/recruitment";
import { startCandidateRoleplay } from "@/app/actions/roleplay";
import { ApplicantSchema, ApplicantData, DOMINICAN_PROVINCES } from "@/lib/validators/recruitment";
import { RecruitmentFollowUp } from "./RecruitmentFollowUp";
import { DocumentUploadPanel } from "./DocumentUploadPanel";
import { User, PlaySquare, Mic, ClipboardCheck, UploadCloud, CheckCircle2, AlertCircle, type LucideIcon } from "lucide-react";

export default function RecruitmentFunnel() {
  const router = useRouter();
  const [step, setStep] = useState<number>(1);
  const [isPending, startTransition] = useTransition();
  const [isStartingRoleplay, setIsStartingRoleplay] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [accessNextAction, setAccessNextAction] = useState<"login" | "register" | "recover" | null>(null);
  const [terminal, setTerminal] = useState(false);
  const [canUploadCv, setCanUploadCv] = useState(false);
  const [applicationStatus, setApplicationStatus] = useState<string | null>(null);

  /**
   * Re-reads the authoritative step from the server. The client never derives
   * the funnel step from its own action result: persisted state decides.
   */
  const syncFromServer = async () => {
    const result = await getMyApplicationAction();
    if (!result.success || !result.data.found) {
      setCanUploadCv(false);
      return;
    }
    setCanUploadCv(result.data.canUploadCv === true);
    setStep(result.data.funnelStep);
    setTerminal(result.data.terminal === true);
    setApplicationStatus(result.data.applicationStatus);
  };

  // Form state
  const [formData, setFormData] = useState<Omit<ApplicantData, "speedtestMbps"> & { speedtestMbps: string }>({
    name: "",
    email: "",
    phone: "",
    country: "",
    englishLevel: "B2",
    speedtestMbps: "",
    efsetLink: "",
    cvUrl: undefined,
  });

  // Restore the persisted application state on mount (server-derived step).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await getMyApplicationAction();
        if (cancelled || !result.success) return;
        const data = result.data;
        if (!data.found) return;
        const restoredName = data.name;
        const restoredEmail = data.email;
        setCanUploadCv(data.canUploadCv === true);
        setStep(data.funnelStep);
        setTerminal(data.terminal === true);
        setApplicationStatus(data.applicationStatus);
        setFormData((prev) => ({
          ...prev,
          name: prev.name || restoredName,
          email: prev.email || restoredEmail,
        }));
      } catch {
        // Restore is best-effort; the form stays usable at step 1.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleApply = () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setAccessNextAction(null);
    startTransition(async () => {
      const validation = ApplicantSchema.safeParse({
        ...formData,
        speedtestMbps: formData.speedtestMbps === "" ? undefined : Number(formData.speedtestMbps),
      });
      
      if (!validation.success) {
        const issue = validation.error.issues[0];
        setErrorMsg(issue.path[0] === "efsetLink"
          ? formData.efsetLink.trim().length === 0
            ? "El enlace HTTPS de tu certificado EFSET es obligatorio para enviar la postulación."
            : "Introduce un enlace HTTPS válido a tu certificado EFSET."
          : issue.message);
        return;
      }

      const result = await submitApplicationAction(validation.data);
      if (result.success) {
        // The application has already been saved. Restoring the next step is best-effort;
        // a temporary refresh failure must not hide the access instructions.
        try { await syncFromServer(); } catch { /* The server will restore the step on reload. */ }
        if ("accountAccess" in result && result.accountAccess === 'invited') {
          setInfoMsg("¡Tu postulación fue guardada! Enviamos a tu correo un enlace seguro para activar tu cuenta de candidato y continuar el proceso. Revisa también la carpeta de spam.");
        } else if ("accountAccess" in result && result.accountAccess === 'existing') {
          setInfoMsg("Tu postulación está guardada. Si ya configuraste una contraseña, inicia sesión. Si nunca creaste una o no puedes entrar, utiliza «Recuperar o activar acceso» para recibir un enlace seguro en tu correo.");
          setAccessNextAction("recover");
        } else if ("accountAccess" in result && result.accountAccess === 'manual') {
          setInfoMsg("Tu postulación quedó guardada. No pudimos preparar automáticamente tu acceso. Si todavía no tienes cuenta, créala con el mismo correo; si ya existe una cuenta, inicia sesión o recupera tu acceso. No necesitas volver a postularte.");
          setAccessNextAction("register");
        } else if ("alreadyApplied" in result && result.alreadyApplied) {
          setInfoMsg("Ya existe una postulación con este correo. Si nunca configuraste una contraseña, recupérala mediante un enlace seguro enviado a tu correo.");
          setAccessNextAction("login");
        }
      } else {
        setErrorMsg(result.error || "Ocurrió un error inesperado.");
      }
    });
  };

  const handleContinueInduction = () => {
    setErrorMsg(null);
    setInfoMsg(null);
    startTransition(async () => {
      const result = await acknowledgeInductionAction();
      if (result.success) {
        await syncFromServer();
        return;
      }
      if (result.code === "UNAUTHORIZED") {
        setErrorMsg("Para continuar con el roleplay necesitas iniciar sesión con el correo de tu postulación. Redirigiendo…");
        setTimeout(() => router.push("/login?next=%2Fcandidate"), 1500);
        return;
      }
      setErrorMsg(result.error || "No pudimos registrar tu avance. Inténtalo de nuevo.");
    });
  };

  const handleStartRoleplay = () => {
    setErrorMsg(null);
    setIsStartingRoleplay(true);
    startTransition(async () => {
      const result = await startCandidateRoleplay();
      setIsStartingRoleplay(false);

      if (result.success) {
        router.push(`/roleplays/${result.data.sessionId}`);
        return;
      }

      if ("requiresAuth" in result && result.requiresAuth) {
        setErrorMsg("Para continuar con el roleplay necesitas iniciar sesión o registrarte con el mismo correo de tu postulación. Redirigiendo…");
        setTimeout(() => router.push("/login?next=/postular"), 1500);
        return;
      }

      setErrorMsg(result.error || "No se pudo iniciar el roleplay.");
    });
  };

  return (
    <div className="recruitment-funnel mx-auto w-full max-w-4xl rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-[0_24px_80px_rgba(2,6,23,0.28)] sm:p-7 md:p-8">
      {terminal ? (
        <RecruitmentFollowUp terminal applicationStatus={applicationStatus} />
      ) : (
        <>
      {/* Visual Progress */}
      <div className="mb-6 border-b border-slate-200 pb-5">
        <p className="mb-3 text-sm font-semibold text-[var(--theme-recruitment-accent)]" aria-live="polite">Etapa {step} de 4</p>
        <div role="list" aria-label="Etapas de la postulación" className="flex items-start justify-between gap-1 sm:gap-2">
        <StepIndicator icon={User} label="Postulación" active={step >= 1} current={step === 1} />
        <StepIndicator icon={PlaySquare} label="Inducción" active={step >= 2} current={step === 2} />
        <StepIndicator icon={Mic} label="Roleplay" active={step >= 3} current={step === 3} />
        <StepIndicator icon={ClipboardCheck} label="Seguimiento" active={step >= 4} current={step === 4} />
        </div>
      </div>

      {/* STEP 1: Application Form */}
      {step === 1 && (
        <div className="space-y-6 animate-in fade-in">
          <div>
            <h2 className="text-xl font-bold tracking-tight text-slate-900">Inicia tu proceso de postulación</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">Completa tus datos de contacto y preparación. El currículum es opcional en esta etapa.</p>
          </div>
          
          {errorMsg && (
            <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-medium text-red-700">
              <AlertCircle className="w-4 h-4" /> {errorMsg}
            </div>
          )}

          {infoMsg && (
            <div role="status" className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3.5 text-sm font-medium text-blue-700">
              <CheckCircle2 className="w-4 h-4 shrink-0" /> {infoMsg}
            </div>
          )}

          {accessNextAction && <CandidateAccessLinks action={accessNextAction} />}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-4">
            <label className="flex min-w-0 flex-col gap-2 text-sm font-semibold text-slate-700">
              Nombre completo
            <input 
              type="text" autoComplete="name" required aria-label="Nombre completo" placeholder="Nombre completo" 
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 shadow-sm outline-none transition duration-200 hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
              value={formData.name} onChange={(e) => setFormData({...formData, name: e.target.value})}
            />
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-semibold text-slate-700">
              Correo electrónico
            <input 
              type="email" autoComplete="email" required aria-label="Correo electrónico" placeholder="Correo electrónico" 
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 shadow-sm outline-none transition duration-200 hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
              value={formData.email} onChange={(e) => setFormData({...formData, email: e.target.value})}
            />
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-semibold text-slate-700">
              Teléfono
            <input 
              type="tel" autoComplete="tel" required aria-label="Teléfono" placeholder="Teléfono (Ej: +123456789)" 
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 shadow-sm outline-none transition duration-200 hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
              value={formData.phone} onChange={(e) => setFormData({...formData, phone: e.target.value})}
            />
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-semibold text-slate-700">
              Provincia de residencia
            <select
              required aria-label="Provincia de residencia"
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 shadow-sm outline-none transition hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
              value={formData.country} onChange={(e) => setFormData({ ...formData, country: e.target.value })}
            >
              <option value="" disabled>Selecciona tu provincia</option>
              {DOMINICAN_PROVINCES.map((province) => <option key={province} value={province}>{province}</option>)}
            </select>
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-semibold text-slate-700">
              Nivel de inglés
            <select required aria-label="Nivel de inglés" className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 shadow-sm outline-none transition hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
              value={formData.englishLevel}
              onChange={(e) => setFormData({ ...formData, englishLevel: e.target.value as ApplicantData["englishLevel"] })}
            >
              <option value="B1">Inglés B1 — Intermedio</option>
              <option value="B2">Inglés B2 — Intermedio alto</option>
              <option value="C1">Inglés C1 — Avanzado</option>
              <option value="C2">Inglés C2 — Dominio</option>
            </select>
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-semibold text-slate-700">
              Velocidad de descarga (Mbps)
              <input type="text" inputMode="numeric" pattern="[0-9]+" required
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 shadow-sm outline-none transition duration-200 hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
                value={formData.speedtestMbps}
                placeholder="Ej. 100"
                onChange={(e) => {
                  const value = e.target.value;
                  if (/^\d*$/.test(value)) {
                    setFormData((previous) => ({ ...previous, speedtestMbps: value.replace(/^0+(?=\d)/, "") }));
                  }
                }}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-2 text-sm font-semibold text-slate-700 sm:col-span-2">
              Enlace al currículum (opcional)
            <input type="url" aria-label="Enlace al currículum" placeholder="Enlace al currículum (opcional, HTTPS)"
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 shadow-sm outline-none transition duration-200 hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
              value={formData.cvUrl ?? ""}
              onChange={(e) => setFormData({ ...formData, cvUrl: e.target.value || undefined })}
            />
            </label>
            <div className="space-y-2 sm:col-span-2">
              <label htmlFor="efset-certificate-url" className="block text-sm font-semibold text-slate-700">
                Enlace del certificado EFSET <span className="text-[var(--candidate-error-text)]">(obligatorio)</span>
              </label>
              <p id="efset-certificate-help" className="text-xs leading-5 text-slate-600">
                Debe ser un enlace HTTPS a tu certificado EFSET. Se requiere para enviar la postulación.
              </p>
              <p className="text-xs leading-5 text-slate-600">
                <a href="https://www.efset.org/es/english-certificate/" target="_blank" rel="noopener noreferrer" className="font-semibold text-[var(--theme-recruitment-accent)] underline underline-offset-2 hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1764bf]">Obtener certificado gratis</a>
                {" · "}
                <a href="https://www.efset.org/es/retrieve-certificate/" target="_blank" rel="noopener noreferrer" className="font-semibold text-[var(--theme-recruitment-accent)] underline underline-offset-2 hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1764bf]">Recuperar certificado</a>
              </p>
              <input
                id="efset-certificate-url"
                type="url" required aria-describedby="efset-certificate-help" placeholder="https://..."
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-medium text-slate-900 placeholder:text-slate-500 shadow-sm outline-none transition duration-200 hover:border-slate-400 focus:border-[#1764bf] focus:ring-4 focus:ring-[#1764bf]/15"
                value={formData.efsetLink} onChange={(e) => setFormData({...formData, efsetLink: e.target.value})}
              />
            </div>
          </div>

          <div className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-5 py-6 text-center text-slate-600">
            <UploadCloud className="w-8 h-8 mb-2" />
            <span className="text-sm">Revisa tus datos antes de enviar la postulación.</span>
            <p className="mt-2 text-sm font-semibold text-slate-900">Currículum como archivo</p>
            <p className="mt-1 max-w-md text-xs leading-5">Después de guardar tu postulación y activar tu cuenta, podrás adjuntar tu CV en PDF, DOC o DOCX (hasta 10 MB). No necesitas publicar un enlace a tu documento.</p>
            <p className="mt-2 max-w-md text-xs leading-5">También podrás adjuntar ambas caras de tu cédula en un único PDF privado (hasta 10 MB) para revisión de identidad.</p>
          </div>

          <button 
            onClick={handleApply} 
            disabled={isPending}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1764bf] px-5 py-3.5 font-bold text-white shadow-lg shadow-[#1764bf]/20 transition hover:bg-[#1554a8] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1764bf]/30 disabled:cursor-not-allowed disabled:bg-slate-400 disabled:shadow-none"
          >
            {isPending ? "Procesando..." : "Enviar Postulación"}
          </button>
          <p className="text-center text-xs leading-5 text-slate-600">¿Ya enviaste tu solicitud? <Link href="/login?next=%2Fcandidate" className="font-semibold text-[var(--theme-recruitment-accent)] underline underline-offset-2">Inicia sesión para continuar tu proceso.</Link></p>
        </div>
      )}

      {/* Existing application: private document upload, not a new funnel step. */}
      {step >= 2 && (
        canUploadCv ? (
          <div className="mb-6 rounded-2xl bg-slate-950 p-2 text-white">
            <DocumentUploadPanel
              type="CV"
              title="Sube tu currículum"
              description="Adjunta tu CV a esta postulación en PDF, DOC o DOCX (máximo 10 MB). La revisión corresponde al equipo de selección."
            />
            <div className="mt-3">
              <DocumentUploadPanel type="IDENTITY" title="Sube tu cédula" pdfOnly
                description="Incluye el frente y reverso legibles en un solo PDF (máximo 10 MB). El equipo de selección debe verificar ambas caras; subirlo no confirma tu identidad." />
            </div>
          </div>
        ) : (
          <section className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-slate-800">
            <h3 className="font-semibold">Adjunta tu currículum</h3>
            <p className="mt-1 text-sm leading-6 text-slate-600">Activa tu acceso de candidato e inicia sesión para subir el CV y la cédula de forma privada. Tu enlace de postulación no autoriza el acceso a documentos.</p>
            <Link href="/candidate" className="mt-2 inline-block text-sm font-semibold text-[var(--theme-recruitment-accent)] underline underline-offset-2">Ir a la carga privada del CV</Link>
          </section>
        )
      )}

      {/* STEP 2: Materials & Induction */}
      {step === 2 && (
        <div className="space-y-6 animate-in fade-in">
          <h2 className="text-xl font-semibold text-slate-900">Conoce más sobre Intérpretes RD</h2>
          <p className="text-slate-600 text-sm">Continúa cuando estés listo para tu evaluación técnica.</p>

          {infoMsg && (
            <div className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3.5 text-sm font-medium text-blue-700">
              <CheckCircle2 className="w-4 h-4 shrink-0" /> {infoMsg}
            </div>
          )}

          {accessNextAction && <CandidateAccessLinks action={accessNextAction} />}

          {errorMsg && (
            <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-medium text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0" /> {errorMsg}
            </div>
          )}

          <button 
            onClick={handleContinueInduction}
            disabled={isPending}
            className="w-full rounded-xl bg-[#1764bf] px-5 py-3.5 font-bold text-white shadow-lg shadow-[#1764bf]/20 transition hover:bg-[#1554a8] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1764bf]/30 disabled:cursor-not-allowed disabled:bg-slate-400"
          >
            {isPending ? "Guardando…" : "Continuar al Roleplay"}
          </button>
        </div>
      )}

      {/* STEP 3: Assessment (Roleplay) */}
      {step === 3 && (
        <div className="space-y-6 animate-in fade-in text-center">
          <div className="w-16 h-16 bg-[#1764bf]/10 rounded-full flex items-center justify-center mx-auto mb-4">
            <Mic className="w-8 h-8 text-[var(--theme-recruitment-accent)]" />
          </div>
          <h2 className="text-xl font-semibold text-slate-900">Evaluación Práctica (Roleplay)</h2>
          <p className="text-slate-600">Nuestro sistema o reclutador evaluará tu nivel de interpretación y protocolo. Basado en esta evaluación se actualizará el estado de tu candidatura en el sistema.</p>
          
          <div className="p-6 bg-slate-50 border border-slate-200 rounded-lg text-left">
            <h3 className="font-medium text-slate-900 mb-2">Instrucciones:</h3>
            <ul className="list-disc list-inside text-sm text-slate-600 space-y-1">
              <li>Asegúrate de estar en un lugar silencioso.</li>
              <li>Mantén a mano el material de estudio (Glosario médico/legal).</li>
              <li>Haz click en iniciar cuando estés listo para grabar tu sesión.</li>
            </ul>
          </div>

          {errorMsg && (
            <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-left text-sm font-medium text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0" /> {errorMsg}
            </div>
          )}

          <button 
            onClick={handleStartRoleplay} 
            disabled={isStartingRoleplay || isPending}
            className="w-full rounded-xl bg-[#1764bf] px-5 py-3.5 font-bold text-white shadow-lg shadow-[#1764bf]/20 transition hover:bg-[#1554a8] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#1764bf]/30 disabled:cursor-not-allowed disabled:bg-slate-400 disabled:shadow-none"
          >
            {isStartingRoleplay || isPending ? "Iniciando…" : "Iniciar Simulador de Roleplay"}
          </button>
        </div>
      )}

      {/* STEP 4: Candidate tracking — no fabricated booking widget. */}
      {step === 4 && <RecruitmentFollowUp applicationStatus={applicationStatus} />}
        </>
      )}
    </div>
  );
}

// Visual indicator component
function StepIndicator({ icon: Icon, label, active, current }: { icon: LucideIcon, label: string, active: boolean, current: boolean }) {
  return (
    <div role="listitem" aria-current={current ? "step" : undefined} className={`flex min-w-0 flex-1 flex-col items-center gap-1 sm:gap-2 text-center ${active ? 'text-[var(--theme-recruitment-accent)]' : 'text-slate-500'}`}>
      <div className={`w-8 h-8 sm:w-10 sm:h-10 rounded-full flex items-center justify-center border-2 transition-colors ${current ? 'border-[#1764bf] bg-[#1764bf]/10 text-[var(--theme-recruitment-accent)]' : active ? 'border-[#1764bf] bg-[#1764bf] text-white' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>
        <Icon className="w-5 h-5" aria-hidden="true" />
      </div>
      <span className="max-w-full text-[10px] sm:text-xs leading-tight font-semibold break-words">{label}</span>
    </div>
  );
}

/** Existing candidates may either sign in or activate/reset their password. */
function CandidateAccessLinks({ action }: { action: "login" | "register" | "recover" }) {
  const primary = "inline-flex min-h-11 items-center justify-center rounded-xl bg-[#1764bf] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#1554a8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1764bf]";
  const secondary = "inline-flex min-h-11 items-center justify-center rounded-xl border border-[#1764bf] px-5 py-3 text-sm font-semibold text-[var(--theme-recruitment-accent)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1764bf]";
  if (action === "register") {
    return (
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Link href="/register?next=%2Fcandidate" className={primary}>Crear acceso de candidato</Link>
        <Link href="/login?next=%2Fcandidate" className={secondary}>Iniciar sesión para continuar</Link>
        <Link href="/forgot-password" className={secondary}>Recuperar o activar acceso</Link>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      <Link href="/login?next=%2Fcandidate" className={primary}>Iniciar sesión para continuar</Link>
      <Link href="/forgot-password" className={secondary}>Recuperar o activar acceso</Link>
    </div>
  );
}
