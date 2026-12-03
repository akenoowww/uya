(() => {
  let stored = null;
  try {
    const value = localStorage.getItem("color-scheme");
    if (value === "light" || value === "dark") stored = value;
  } catch {
    // Ignore storage access failures; fall back to system preference.
  }
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute("content", stored ?? "light dark");
  const isDark = stored === "dark"
    || (stored === null && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.mantineColorScheme = isDark ? "dark" : "light";
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.setAttribute("content", isDark ? "#17181b" : "#ffffff");
})();
