(() => {
  try {
    const raw = (localStorage.getItem("deskflow-theme") || "").trim().toLowerCase();
    const nightSet = { night: 1, dark: 1, graphite: 1, midnight: 1 };
    const daySet = { day: 1, light: 1, paper: 1, sage: 1, sand: 1, prism: 1 };
    const prefersDark =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = nightSet[raw] ? "night" : daySet[raw] ? "day" : prefersDark ? "night" : "day";
    document.documentElement.dataset.theme = theme;
    const color = theme === "night" ? "#111215" : "#f4f5f7";
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    for (let i = 0; i < metas.length; i++) {
      metas[i].setAttribute("content", color);
    }
  } catch {
    // Ignore storage/media restrictions in hardened environments
  }
})();
