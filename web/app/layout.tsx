import type { Metadata } from "next";
import { connection } from "next/server";
import "@fontsource-variable/inter";
import "@fontsource-variable/newsreader";
import "./globals.css";
import { AlertProvider } from "./AlertProvider";
import { CommandBar } from "./CommandBar";
import { ServiceStatus } from "./ServiceStatus";

export const metadata: Metadata = {
  title: "Meridian",
  description: "A personal market terminal.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en" data-theme="light">
      <body>
        <CommandBar />
        <main id="workspace" tabIndex={-1}>
          <AlertProvider enabled={process.env.ALERTS_WEB === "private"}>{children}</AlertProvider>
        </main>
        <footer>
          <ServiceStatus />
        </footer>
      </body>
    </html>
  );
}
