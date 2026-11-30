import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const DATE_FORMATTER = new Intl.DateTimeFormat('es-DO', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'America/Santo_Domingo',
});

export function formatDate(date: string | Date): string {
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return '—';
  return DATE_FORMATTER.format(value);
}
