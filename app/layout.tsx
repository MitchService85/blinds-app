import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ServiceWorkerRegister } from "@/components/service-worker-register";
import { SyncBoot } from "@/components/sync-boot";
import { ViewportGuard } from "@/components/keyboard";
import { appVersion, buildSha } from "@/lib/build-id";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Measure",
  description: "Contractor blind measurement app",
  manifest: "/manifest.json",
  // iOS reads this to decide how a home-screen app meets the status bar.
  // black-translucent is what makes env(safe-area-inset-top) report the real
  // notch height — without it iOS overlays the bar but reports 0, and every
  // safe-area padding in globals.css collapses to nothing.
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Measure",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#18181b",
  width: "device-width",
  initialScale: 1,
  // Lets the app paint edge-to-edge so env(safe-area-inset-*) reports the
  // real notch/home-indicator sizes; every top bar pads by it (globals.css).
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      // The build this page was loaded from — read by the version stamp in
      // Settings (components/build-stamp.tsx). See lib/build-id.ts for why it
      // is read here at render time rather than baked into the bundle.
      data-build={buildSha()}
      data-version={appVersion()}
    >
      <body className="min-h-full flex flex-col">
        <ServiceWorkerRegister />
        <SyncBoot />
        <ViewportGuard />
        {children}
      </body>
    </html>
  );
}
