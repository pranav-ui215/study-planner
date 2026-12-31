import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Study Planner",
  description: "Analyze syllabus PDFs and past exam papers with AI vision to rank high-value topics.",
};

const themeInitScript = `
(function () {
  try {
    var saved = localStorage.getItem("study-planner-theme");
    var pref = (saved === "light" || saved === "dark" || saved === "system") ? saved : "system";
    var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var resolved = pref === "system" ? (prefersDark ? "dark" : "light") : pref;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
