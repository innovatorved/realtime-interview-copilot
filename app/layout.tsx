import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
  display: "swap",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
  display: "swap",
});

import { AppBackdropProvider } from "@/components/AppBackdropContext";
import AppErrorBoundary from "@/components/AppErrorBoundary";
import { AskChatProvider } from "@/components/AskChatProvider";
import { CopilotSessionProvider } from "@/components/CopilotSessionProvider";
import { InterviewContextProvider } from "@/components/InterviewContextProvider";
import { PostHogProvider } from "@/components/PostHogProvider";
import { BottomRightOverlayProvider } from "@/components/shell/BottomRightOverlayStack";
import { SkipLink } from "@/components/shell/SkipLink";
import { TabProvider } from "@/components/TabContext";
import TitleBar from "@/components/TitleBar";
import { TranscriptionProvider } from "@/components/TranscriptionContext";
import { LiveAnnouncerProvider } from "@/components/ui/LiveAnnouncer";
import { APP_DESCRIPTION, APP_DISPLAY_NAME } from "@/lib/constant";
import { PROD_META_CSP } from "@/lib/csp";

export const metadata: Metadata = {
  title: APP_DISPLAY_NAME,
  description: APP_DESCRIPTION,
  icons: {
    icon: [
      { url: "./icons/favicon.ico" },
      { url: "./icons/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "./icons/favicon-32x32.png", sizes: "32x32", type: "image/png" },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <head>
        {/*
          Static export ships no HTTP headers, so we set CSP via meta —
          but ONLY in production builds. React's dev runtime needs
          `eval()` for callstack reconstruction, which would force this
          meta to include `'unsafe-eval'`. We don't want that weakening
          our prod policy, and we don't need the meta in dev at all
          because Electron's renderer session already sets a dev CSP
          via HTTP header (electron/main.ts) that DOES allow
          `'unsafe-eval'`. Browsers enforce the intersection of all CSP
          sources, so a missing-in-meta directive silently overrides
          the more permissive header — which was the source of the
          "eval() is not supported … unsafe-eval … included" warning.

          The Electron dev header CSP, this meta, and public/_headers
          must stay in lockstep — any directive missing from one layer
          is effectively blocked across all of them.

          PostHog hosts use the `https://*.i.posthog.com` wildcard so EU
          (eu.i / eu-assets.i) and the US fallback (us.i / us-assets.i)
          both work without further edits. PostHog injects its sub-feature
          scripts (recorder, web-vitals, surveys, dead-clicks, exception
          autocapture) at runtime, so they need `script-src` — not just
          `connect-src`. They also load assets via `img-src`.
        */}
        {process.env.NODE_ENV === "production" && (
          <meta httpEquiv="Content-Security-Policy" content={PROD_META_CSP} />
        )}
        <meta name="referrer" content="strict-origin-when-cross-origin" />
      </head>
      <body className="font-sans bg-transparent text-text-primary antialiased">
        <AppErrorBoundary>
          <LiveAnnouncerProvider>
            <PostHogProvider>
              <AppBackdropProvider>
                <TabProvider>
                  <TranscriptionProvider>
                    <InterviewContextProvider>
                      <CopilotSessionProvider>
                        <AskChatProvider>
                          <BottomRightOverlayProvider>
                            <SkipLink />
                            <TitleBar />
                            {children}
                          </BottomRightOverlayProvider>
                        </AskChatProvider>
                      </CopilotSessionProvider>
                    </InterviewContextProvider>
                  </TranscriptionProvider>
                </TabProvider>
              </AppBackdropProvider>
            </PostHogProvider>
          </LiveAnnouncerProvider>
        </AppErrorBoundary>
      </body>
    </html>
  );
}
