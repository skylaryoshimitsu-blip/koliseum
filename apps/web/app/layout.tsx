import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { cookies } from "next/headers";
import { FoldsProvider } from "@/components/folds.tsx";
import { MiniChat } from "@/components/mini-chat.tsx";
import { FOLDS_COOKIE, readFolds } from "@/lib/folds.ts";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
const mono = JetBrains_Mono({ variable: "--font-mono-face", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Koliseum",
  description:
    "One view over projects, deployments and databases across GitHub, Vercel and Supabase.",
};

export const viewport: Viewport = {
  themeColor: "#0f1115",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const folds = readFolds((await cookies()).get(FOLDS_COOKIE)?.value);
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body className="min-h-screen">
        <FoldsProvider initial={folds}>{children}<MiniChat /></FoldsProvider>
      </body>
    </html>
  );
}
