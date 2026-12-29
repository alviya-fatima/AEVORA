(() => {
  "use strict";

  const buttons = document.querySelectorAll("[data-copy]");
  buttons.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const selector = btn.getAttribute("data-copy");
      const target = selector ? document.querySelector(selector) : null;
      const text = target ? (target.textContent || "").trim() : "";
      if (!text) return;
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch (_) {
        try {
          const area = document.createElement("textarea");
          area.value = text;
          area.setAttribute("readonly", "");
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          ok = document.execCommand("copy");
          document.body.removeChild(area);
        } catch (_) {
          ok = false;
        }
      }
      const label = btn.textContent;
      btn.textContent = ok ? "Copied" : "Select + copy";
      btn.classList.toggle("done", ok);
      setTimeout(() => {
        btn.textContent = label || "Copy";
        btn.classList.remove("done");
      }, 1500);
    });
  });
})();
