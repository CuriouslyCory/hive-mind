import localFont from "next/font/local";

const sora = localFont({
  src: "./fonts/sora-latin.woff2",
  weight: "600 800",
  display: "swap",
  variable: "--hm-font-sora",
});

const nunitoSans = localFont({
  src: "./fonts/nunito-sans-latin.woff2",
  weight: "400 700",
  display: "swap",
  variable: "--hm-font-nunito-sans",
});

const jetBrainsMono = localFont({
  src: "./fonts/jetbrains-mono-latin.woff2",
  weight: "400 500",
  display: "swap",
  variable: "--hm-font-jetbrains-mono",
});

export const designSystemFontClassName = [
  sora.variable,
  nunitoSans.variable,
  jetBrainsMono.variable,
  "hm-fonts",
].join(" ");
