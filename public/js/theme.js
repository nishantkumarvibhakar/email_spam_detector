(() => {
  try {
    const stored = localStorage.getItem("color-scheme");
    if (stored === "light" || stored === "dark") {
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = stored;
    }
  } catch (_err) {
    // Ignore storage access restrictions; default remains "light dark".
  }
})();
