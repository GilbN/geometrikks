import type { Metadata } from "next";
import type { ReactNode } from "react";
import { siteMetadata } from "@/lib/seo";
import "./landing.css";

export const metadata: Metadata = siteMetadata;

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
