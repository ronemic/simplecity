// Colors that change between the light and dark themes read CSS variables set
// in app/globals.css. `black` is one of them: across the app it means "the text
// color", so text-black/70 and border-black/10 become light-on-dark in the dark
// theme. `white` stays white; use `surface` for card and control backgrounds.
const themed = (name) => `rgb(var(--sc-${name}) / <alpha-value>)`;

module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  darkMode: ["selector", '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        black: themed("black"),
        ink: themed("ink"),
        paper: "#f4f6f8",
        newsprint: "#fbfcfd",
        civic: themed("civic"),
        "civic-hover": themed("civic-hover"),
        "civic-tint": themed("civic-tint"),
        "civic-tint-hover": themed("civic-tint-hover"),
        "on-civic": themed("on-civic"),
        surface: themed("surface"),
        "surface-muted": themed("surface-muted"),
        "surface-hover": themed("surface-hover"),
        "menu-hover": themed("menu-hover"),
        tile: themed("tile"),
        "tile-ink": themed("tile-ink"),
        harbor: "#1d766f",
        moss: "#597d35",
        clay: "#b75f44",
        sun: "#c99d34"
      },
      // Used by any `border` with no color class (Tailwind's own default is a
      // fixed light grey, which shows as a bright line in the dark theme).
      borderColor: {
        DEFAULT: themed("border-default")
      },
      boxShadow: {
        soft: "0 10px 28px rgba(23, 23, 23, 0.08)"
      },
      fontFamily: {
        sans: [
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "sans-serif"
        ],
        mono: ["ui-monospace", "SFMono-Regular", "SF Mono", "Menlo", "monospace"]
      }
    }
  },
  plugins: []
};
