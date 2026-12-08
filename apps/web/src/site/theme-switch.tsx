"use client";

import { useEffect, useState } from "react";
import { Switch } from "../design-system/switch";

export function ThemeSwitch() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const theme = root.dataset.theme;
      setDark(theme === "dark" || (theme !== "light" && query.matches));
    };
    sync();
    query.addEventListener("change", sync);
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      query.removeEventListener("change", sync);
      observer.disconnect();
    };
  }, []);

  return (
    <span className="site-theme">
      <Switch
        aria-label="Dark theme"
        checked={dark}
        onChange={(next) => {
          document.documentElement.dataset.theme = next ? "dark" : "light";
          setDark(next);
        }}
      />
    </span>
  );
}
