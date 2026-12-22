/** Small shared pieces, so colour and wording stay consistent across sections. */

import type { Health, Provider, Severity } from "@koliseum/core";

export const HEALTH_COLOUR: Record<Health, string> = {
  healthy: "text-good",
  warning: "text-warn",
  failing: "text-bad",
};

export const HEALTH_LABEL: Record<Health, string> = {
  healthy: "Healthy",
  warning: "Warning",
  failing: "Failing",
};

export const SEVERITY_COLOUR: Record<Severity, string> = {
  info: "text-accent",
  warning: "text-warn",
  critical: "text-bad",
};

export const PROVIDER_LABEL: Record<Provider, string> = {
  github: "GitHub",
  vercel: "Vercel",
  supabase: "Supabase",
};

/**
 * Status is never carried by colour alone: every dot sits beside its word, so
 * it reads the same to someone who cannot tell the hues apart.
 */
export function HealthDot({ health }: { health: Health }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] ${HEALTH_COLOUR[health]}`}>
      <span aria-hidden="true">●</span>
      {HEALTH_LABEL[health]}
    </span>
  );
}

export function SeverityDot({ severity }: { severity: Severity }) {
  return (
    <span
      className={`flex-none ${SEVERITY_COLOUR[severity]}`}
      title={severity}
      aria-label={severity}
      role="img"
    >
      ●
    </span>
  );
}

/** "4 minutes ago" and friends, from a fixed `now` so server and client agree. */
export function sinceWords(iso: string | null, now: Date): string {
  if (iso === null) return "never";
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins === 1) return "1 minute ago";
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours === 1) return "1 hour ago";
  if (hours < 24) return `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export function clockWords(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", {
    hour: "2-digit", minute: "2-digit", timeZone,
  });
}

export function Panel({
  title, children, tone = "plain", action,
}: {
  title: string;
  children: React.ReactNode;
  tone?: "plain" | "warn";
  action?: React.ReactNode;
}) {
  const border = tone === "warn" ? "border-warn-line" : "border-line";
  return (
    <section className={`rounded-[14px] border ${border} bg-card px-5 py-4.5`}>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        {action ? <div className="ml-auto">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A section the spec defers to a later phase. Shown, but visibly inert. */
export function Placeholder({ title, note }: { title: string; note: string }) {
  return (
    <section className="rounded-[14px] border border-dashed border-line bg-card/40 px-5 py-4.5">
      <h2 className="m-0 text-[15px] font-semibold text-muted">{title}</h2>
      <p className="mt-1.5 mb-0 text-[12px] text-faint">{note}</p>
    </section>
  );
}
