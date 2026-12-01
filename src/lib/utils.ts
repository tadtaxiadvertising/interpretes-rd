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

const TIME_FORMATTER = new Intl.DateTimeFormat('es-DO', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
  timeZone: 'America/Santo_Domingo',
});

export function formatDate(date: string | Date): string {
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return '—';
  return DATE_FORMATTER.format(value);
}

export function formatTime(date: string | Date): string {
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return '—';
  return TIME_FORMATTER.format(value);
}
