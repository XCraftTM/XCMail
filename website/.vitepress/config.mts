import { defineConfig } from "vitepress";

export default defineConfig({
  lang: "en-US",
  title: "XCMail",
  description:
    "XCMail is a free, open-source desktop mail client for Windows: Gmail, Google Calendar and Google Contacts plus mail accounts of any other provider (IMAP/SMTP) in one app.",
  // /datenschutz instead of /datenschutz.html (GitHub Pages serves both).
  cleanUrls: true,
  lastUpdated: false,
  head: [["meta", { name: "theme-color", content: "#0f6cbd" }]],
  themeConfig: {
    nav: [
      { text: "Home", link: "/" },
      { text: "Privacy", link: "/datenschutz" },
      { text: "Legal notice", link: "/impressum" },
      { text: "Source code", link: "https://github.com/XCraftTM/XCMail" },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/XCraftTM/XCMail" }],
    outline: { level: [2, 2], label: "On this page" },
    docFooter: { prev: false, next: false },
    darkModeSwitchLabel: "Appearance",
    returnToTopLabel: "Return to top",
    footer: {
      message:
        '<a href="/datenschutz">Privacy Policy</a> · <a href="/impressum">Legal notice</a> · <a href="https://github.com/XCraftTM/XCMail">Source code</a>',
      copyright: "© Erik Selesnev (XCraftTM)",
    },
  },
});
