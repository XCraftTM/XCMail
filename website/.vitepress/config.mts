import { defineConfig } from "vitepress";

export default defineConfig({
  lang: "de-DE",
  title: "XCMail",
  description:
    "XCMail ist ein kostenloser Desktop-Client für Windows, der Gmail, Google Kalender und Google Kontakte in einer App zusammenführt.",
  // /datenschutz instead of /datenschutz.html (GitHub Pages serves both).
  cleanUrls: true,
  lastUpdated: false,
  head: [["meta", { name: "theme-color", content: "#0f6cbd" }]],
  themeConfig: {
    nav: [
      { text: "Start", link: "/" },
      { text: "Datenschutz", link: "/datenschutz" },
      { text: "Impressum", link: "/impressum" },
      { text: "English", link: "/datenschutz#english" },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/XCraftTM/XCMail" }],
    outline: { level: [2, 2], label: "Auf dieser Seite" },
    docFooter: { prev: false, next: false },
    darkModeSwitchLabel: "Design",
    returnToTopLabel: "Nach oben",
    footer: {
      message: '<a href="/datenschutz">Datenschutzerklärung / Privacy Policy</a> · <a href="/impressum">Impressum</a>',
      copyright: "© Erik Selesnev (XCraftTM)",
    },
  },
});
