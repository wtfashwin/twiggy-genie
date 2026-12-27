import type { Metadata, Viewport } from "next";
import { Geist_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { VercelAnalytics } from "@/components/analytics";
import { onVercel } from "@/server/config";
import "./globals.css";

const sans = Plus_Jakarta_Sans({
  variable: "--font-sans-face",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Twiggy Genie",
  description: "Order food from Twiggy by chat, or from any MCP-capable AI assistant.",
};

/** viewport-fit=cover lets pages pad for the notch with env(safe-area-inset-*). Zoom stays on. */
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${sans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}
        {/* Page views only, on Vercel only: Docker and local runs load nothing. */}
        {onVercel() && <VercelAnalytics />}
      </body>
    </html>
  );
}
