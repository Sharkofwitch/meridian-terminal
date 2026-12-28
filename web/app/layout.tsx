import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/newsreader";
import "./globals.css";
import { CommandBar } from "./CommandBar";
import { ServiceStatus } from "./ServiceStatus";

export const metadata: Metadata = {
  title: "Meridian",
  description: "A personal market terminal.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light">
      <body>
        <CommandBar />
        <main id="workspace" tabIndex={-1}>{children}</main>
        <footer>
          <ServiceStatus />
        </footer>
      </body>
    </html>
  );
}
