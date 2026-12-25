/** The Settings heading, with its pages under it. */

import Link from "next/link";

const PAGES = [["/settings", "General"], ["/settings/automations", "Automations"]] as const;

export function SettingsTabs({ page }: { page: (typeof PAGES)[number][0] }) {
  return (
    <>
      <h1 className="m-0 text-[26px] font-bold tracking-[-0.01em]">Settings</h1>
      <nav aria-label="Settings" className="-mt-1 flex gap-5 border-b border-line">
        {PAGES.map(([href, label]) => (
          <Link
            key={href} href={href} aria-current={href === page ? "page" : undefined}
            className={`-mb-px border-b-2 px-0.5 py-2 text-[13px] ${href === page ? "border-blood font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}
          >
            {label}
          </Link>
        ))}
      </nav>
    </>
  );
}
