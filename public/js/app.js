(() => {
  const HISTORY_KEY = "spamshield_recent_scans_v1";
  const MAX_HISTORY = 8;
  const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 46; // ~289.03

  const form = document.getElementById("spam-form");
  const subjectInput = document.getElementById("subject");
  const textarea = document.getElementById("email");
  const errorBox = document.getElementById("email-error");
  const errorText = errorBox?.querySelector(".error-text");
  const submitBtn = document.getElementById("submit-btn");
  const clearBtn = document.getElementById("clear-btn");
  const copyReportBtn = document.getElementById("copy-report-btn");
  const charCount = document.getElementById("char-count");
  const wordCount = document.getElementById("word-count");
  const resultRegion = document.getElementById("result-region");
  const announcer = document.getElementById("live-announcer");
  const themeToggle = document.getElementById("theme-toggle");
  const historyPanel = document.getElementById("history-panel");
  const historyList = document.getElementById("history-list");
  const clearHistoryBtn = document.getElementById("clear-history-btn");
  const scanCountEl = document.getElementById("session-scan-count");

  // --- Theme toggle (two-state override backed by <meta name="color-scheme">) ---
  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function getSystemScheme() {
    return darkQuery.matches ? "dark" : "light";
  }

  function getRenderedScheme() {
    const content = colorSchemeMeta?.content;
    if (content === "light" || content === "dark") return content;
    return getSystemScheme();
  }

  themeToggle?.addEventListener("click", () => {
    if (!colorSchemeMeta) return;
    const target = getRenderedScheme() === "dark" ? "light" : "dark";
    const system = getSystemScheme();
    try {
      if (target === system) {
        localStorage.removeItem("color-scheme");
        colorSchemeMeta.content = "light dark";
      } else {
        localStorage.setItem("color-scheme", target);
        colorSchemeMeta.content = target;
      }
    } catch (_err) {
      colorSchemeMeta.content = target;
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key === "color-scheme" && colorSchemeMeta) {
      colorSchemeMeta.content = e.newValue === "light" || e.newValue === "dark" ? e.newValue : "light dark";
    }
  });

  if (!form || !textarea || !errorBox || !submitBtn || !resultRegion) {
    return;
  }

  const MAX_LEN = Number(textarea.getAttribute("maxlength")) || 10000;
  const MIN_LEN = Number(textarea.getAttribute("minlength")) || 3;
  const supportsUserInvalid = CSS.supports("selector(:user-invalid)");

  const SAMPLES = {
    phishing: {
      subject: "URGENT: Your account will be suspended",
      email:
        "Security alert: unusual sign-in detected on your bank account! Please verify your password immediately at http://secure-verify-login.example or your account will be closed within 24 hours."
    },
    lottery: {
      subject: "Congratulations! You won a $2,500 gift card",
      email:
        "WINNER ANNOUNCEMENT!! You have been selected to receive a $2,500 cash reward and a 90% discount voucher. Click http://claim-prize.example now to claim your free prize immediately!"
    },
    meeting: {
      subject: "Project standup moved to 10:30 AM",
      email:
        "Hi team, please find the updated sprint slides attached. The meeting tomorrow has been moved to 10:30 AM in conference room B so we can review the timeline before Friday's demo."
    },
    order: {
      subject: "Your order has been shipped",
      email:
        "Hi there, your parcel has been dispatched and is scheduled to arrive tomorrow by 7 PM. Thank you for shopping with us — reply to this email if you need any help with your delivery."
    }
  };

  let announceTimer;
  let lastReportText = "";
  const dirtyState = new WeakMap();

  function linkError(el, shown) {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
    else el.removeAttribute("aria-describedby");
  }

  function announce(message) {
    if (!announcer) return;
    clearTimeout(announceTimer);
    announcer.textContent = "";
    announceTimer = setTimeout(() => {
      announcer.textContent = message;
    }, 300);
  }

  function updateCounters() {
    const text = textarea.value;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    if (wordCount) {
      wordCount.textContent = `${words.toLocaleString()} ${words === 1 ? "word" : "words"}`;
    }
    if (charCount) {
      charCount.textContent = `${text.length.toLocaleString()} / ${MAX_LEN.toLocaleString()} chars`;
    }
  }

  function applyCustomValidity() {
    const raw = textarea.value;
    const trimmed = raw.trim();
    if (!raw) {
      textarea.setCustomValidity("Please enter an email message before analyzing.");
    } else if (!trimmed) {
      textarea.setCustomValidity("Email message cannot contain only spaces.");
    } else if (trimmed.length < MIN_LEN) {
      textarea.setCustomValidity(
        `Please enter at least ${MIN_LEN} non-space characters of email text.`
      );
    } else if (trimmed.length > MAX_LEN) {
      textarea.setCustomValidity(
        `Please shorten the message to ${MAX_LEN.toLocaleString()} characters or fewer.`
      );
    } else {
      textarea.setCustomValidity("");
    }
  }

  function showError(message, shouldAnnounce = false) {
    if (errorText) errorText.textContent = message;
    errorBox.classList.add("visible");
    textarea.classList.add("user-invalid-fallback");
    textarea.classList.remove("user-valid-fallback");
    textarea.setAttribute("aria-invalid", "true");
    linkError(textarea, true);
    if (shouldAnnounce) announce(`Error: ${message}`);
  }

  function clearError() {
    errorBox.removeAttribute("data-server-error");
    errorBox.classList.remove("visible");
    textarea.classList.remove("user-invalid-fallback");
    textarea.setAttribute("aria-invalid", "false");
    linkError(textarea, false);
  }

  function syncValidationState(shouldAnnounce = false) {
    applyCustomValidity();
    if (textarea.validity.valid) {
      clearError();
      if (!supportsUserInvalid) textarea.classList.add("user-valid-fallback");
      return true;
    }
    const msg =
      textarea.validationMessage ||
      `Please enter at least ${MIN_LEN} non-space characters of email text.`;
    showError(msg, shouldAnnounce);
    return false;
  }

  function animateVisuals(root = document) {
    root.querySelectorAll(".gauge-arc[data-percent]").forEach((arc) => {
      const pct = Math.max(0, Math.min(100, Number(arc.dataset.percent) || 0));
      const offset = GAUGE_CIRCUMFERENCE * (1 - pct / 100);
      arc.style.strokeDashoffset = String(offset);
    });
    root.querySelectorAll(".split-fill-spam[data-width]").forEach((bar) => {
      const pct = Math.max(0, Math.min(100, Number(bar.dataset.width) || 0));
      bar.style.width = `${pct}%`;
    });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function buildHighlightedPreview(fullText, highlightedTerms) {
    const container = el("div", "highlight-body");
    if (!highlightedTerms || !highlightedTerms.length) {
      container.textContent = fullText;
      return container;
    }

    const termMap = new Map();
    for (const item of highlightedTerms) {
      termMap.set(item.word.toLowerCase(), item.kind);
    }

    // Split text while preserving whitespace and punctuation; render only text nodes & <mark>.
    const parts = fullText.split(/([A-Za-z0-9]+)/);
    for (const part of parts) {
      const kind = termMap.get(part.toLowerCase());
      if (kind === "spam" || kind === "safe") {
        const mark = el("mark", kind === "spam" ? "mark-spam" : "mark-safe", part);
        container.append(mark);
      } else {
        container.append(document.createTextNode(part));
      }
    }
    return container;
  }

  function formatPlainReport(data, subject, body) {
    const lines = [
      `SpamShield Analysis Report`,
      `Verdict: ${data.result} (${data.riskLevel.label})`,
      `Spam probability: ${data.spamPercent}% | Confidence: ${data.confidence}%`,
      subject ? `Subject: ${subject}` : null,
      `Checks flagged: ${data.flaggedChecksCount} / ${data.riskChecks.length}`,
      data.topSignals?.length ? `Top signals: ${data.topSignals.join(", ")}` : null,
      `Preview: ${body.slice(0, 120)}${body.length > 120 ? "..." : ""}`
    ].filter(Boolean);
    return lines.join("\n");
  }

  function renderPrediction(data, subject, body) {
    const card = el("div", `report-card ${data.isSpam ? "is-spam" : "is-safe"}`);

    // Verdict header + SVG Gauge
    const top = el("div", "verdict-top");
    const gauge = el("div", "gauge");
    gauge.setAttribute("role", "img");
    gauge.setAttribute("aria-label", `Spam probability ${data.spamPercent} percent`);

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 110 110");
    svg.setAttribute("width", "108");
    svg.setAttribute("height", "108");

    const track = document.createElementNS(svgNS, "circle");
    track.setAttribute("class", "gauge-track");
    track.setAttribute("cx", "55");
    track.setAttribute("cy", "55");
    track.setAttribute("r", "46");
    track.setAttribute("stroke-width", "9");
    track.setAttribute("fill", "none");

    const arc = document.createElementNS(svgNS, "circle");
    arc.setAttribute("class", "gauge-arc");
    arc.setAttribute("cx", "55");
    arc.setAttribute("cy", "55");
    arc.setAttribute("r", "46");
    arc.setAttribute("stroke-width", "9");
    arc.setAttribute("fill", "none");
    arc.setAttribute("stroke-linecap", "round");
    arc.dataset.percent = String(data.spamPercent);

    svg.append(track, arc);

    const gaugeCenter = el("div", "gauge-center");
    gaugeCenter.append(
      el("strong", "gauge-value", `${data.spamPercent}%`),
      el("span", "gauge-caption", "Spam risk")
    );
    gauge.append(svg, gaugeCenter);

    const info = el("div", "verdict-info");
    const badges = el("div", "verdict-badges");
    badges.append(
      el("span", "verdict-tag", data.result),
      el("span", `risk-pill risk-${data.riskLevel.key}`, data.riskLevel.label)
    );
    const title = el("h3", "verdict-title", data.verdictTitle);
    const summary = el("p", "verdict-summary");
    summary.append("Model confidence: ", el("strong", "", `${data.confidence}%`), " · ");
    summary.append(
      `${data.flaggedChecksCount} of ${data.riskChecks.length} heuristic checks flagged.`
    );
    info.append(badges, title, summary);
    top.append(gauge, info);

    // Split meter
    const split = el("div", "split-meter");
    split.setAttribute("aria-label", "Classification score split");
    const splitLabels = el("div", "split-labels");
    const spamLbl = el("span");
    spamLbl.append("Spam score: ", el("strong", "", `${data.spamPercent}%`));
    const safeLbl = el("span");
    safeLbl.append("Safe score: ", el("strong", "", `${data.safePercent}%`));
    splitLabels.append(spamLbl, safeLbl);

    const splitTrack = el("div", "split-track");
    const splitFill = el("div", "split-fill-spam");
    splitFill.dataset.width = String(data.spamPercent);
    splitTrack.append(splitFill);
    split.append(splitLabels, splitTrack);

    // Heuristic security checks
    const checksBlock = el("div", "report-block");
    checksBlock.append(el("h4", "block-title", "Security Checks"));
    const checksList = el("ul", "checks-list");
    for (const check of data.riskChecks) {
      const li = el("li", `check-item ${check.flagged ? "flagged" : "clean"}`);
      const icon = el("span", "check-icon", check.flagged ? "!" : "✓");
      icon.setAttribute("aria-hidden", "true");
      li.append(icon, el("span", "check-name", check.label), el("span", "check-detail", check.detail));
      checksList.append(li);
    }
    checksBlock.append(checksList);

    card.append(top, split, checksBlock);

    // Risk & trust signals
    const hasSpam = Array.isArray(data.spamSignals) && data.spamSignals.length > 0;
    const hasSafe = Array.isArray(data.safeSignals) && data.safeSignals.length > 0;
    if (hasSpam || hasSafe) {
      const signalsGrid = el("div", "report-block signals-grid");
      if (hasSpam) {
        const col = el("div");
        col.append(el("h4", "block-title signal-heading-spam", "Risk Signals"));
        const ul = el("ul", "signal-chips");
        for (const s of data.spamSignals) ul.append(el("li", "chip chip-spam", s.label));
        col.append(ul);
        signalsGrid.append(col);
      }
      if (hasSafe) {
        const col = el("div");
        col.append(el("h4", "block-title signal-heading-safe", "Trust Signals"));
        const ul = el("ul", "signal-chips");
        for (const s of data.safeSignals) ul.append(el("li", "chip chip-safe", s.label));
        col.append(ul);
        signalsGrid.append(col);
      }
      card.append(signalsGrid);
    }

    // Highlighted text preview (safely built with DOM text nodes)
    if (Array.isArray(data.highlightedTerms) && data.highlightedTerms.length > 0) {
      const details = el("details", "highlight-details");
      details.append(el("summary", "", "Inspect highlighted keywords in message"));
      const combined = subject ? `Subject: ${subject}\n\n${body}` : body;
      details.append(buildHighlightedPreview(combined, data.highlightedTerms));
      card.append(details);
    }

    resultRegion.replaceChildren(card);
    lastReportText = formatPlainReport(data, subject, body);
    if (copyReportBtn) {
      copyReportBtn.hidden = false;
      copyReportBtn.textContent = "Copy Report";
    }
    requestAnimationFrame(() => animateVisuals(card));
  }

  function renderEmptyState() {
    const empty = el("div", "empty-state");
    const iconWrap = el("div", "empty-icon");
    iconWrap.setAttribute("aria-hidden", "true");
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "32");
    svg.setAttribute("height", "32");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    for (const d of ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", "M12 8v4", "M12 16h.01"]) {
      const p = document.createElementNS(svgNS, "path");
      p.setAttribute("d", d);
      svg.append(p);
    }
    iconWrap.append(svg);

    const ul = el("ul", "empty-features");
    ul.append(
      el("li", "", "Detects phishing & urgency cues"),
      el("li", "", "Flags suspicious links, amounts & discounts"),
      el("li", "", "Explains key ML risk & trust signals")
    );

    empty.append(
      iconWrap,
      el("h3", "", "Ready to analyze"),
      el("p", "", "Paste an email on the left or pick a sample preset to inspect its spam probability, risk checks, and top contributing words."),
      ul
    );
    resultRegion.replaceChildren(empty);
    lastReportText = "";
    if (copyReportBtn) copyReportBtn.hidden = true;
  }

  // --- Recent scans history (localStorage) ---
  function loadHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_err) {
      return [];
    }
  }

  function saveHistory(items) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY)));
    } catch (_err) {
      // Ignore quota/storage restrictions.
    }
  }

  function formatRelativeTime(timestamp) {
    const diffSec = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
    if (diffSec < 60) return "just now";
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return new Date(timestamp).toLocaleDateString();
  }

  function renderHistory() {
    const items = loadHistory();
    if (scanCountEl) scanCountEl.textContent = String(items.length);
    if (!historyPanel || !historyList) return;

    if (!items.length) {
      historyPanel.hidden = true;
      historyList.replaceChildren();
      return;
    }

    historyPanel.hidden = false;
    const nodes = items.map((entry) => {
      const li = el("li");
      const btn = el("button", "history-item-btn");
      btn.type = "button";
      const badge = el("span", `history-badge ${entry.isSpam ? "spam" : "safe"}`, entry.result);
      const snippetText = entry.subject
        ? `${entry.subject} — ${entry.email}`
        : entry.email;
      const snippet = el("span", "history-text", snippetText);
      const meta = el(
        "span",
        "history-meta",
        `${entry.spamPercent}% risk · ${formatRelativeTime(entry.ts)}`
      );
      btn.append(badge, snippet, meta);
      btn.addEventListener("click", () => {
        if (subjectInput) subjectInput.value = entry.subject || "";
        textarea.value = entry.email || "";
        textarea.setCustomValidity("");
        clearError();
        updateCounters();
        textarea.focus();
        form.requestSubmit();
      });
      li.append(btn);
      return li;
    });
    historyList.replaceChildren(...nodes);
  }

  function recordScan(subject, email, data) {
    const items = loadHistory();
    const deduped = items.filter(
      (item) => !(item.email === email && (item.subject || "") === subject)
    );
    deduped.unshift({
      subject,
      email,
      result: data.result,
      isSpam: data.isSpam,
      spamPercent: data.spamPercent,
      ts: Date.now()
    });
    saveHistory(deduped);
    renderHistory();
  }

  // Hydrate server-rendered state
  animateVisuals(resultRegion);
  updateCounters();
  renderHistory();
  if (errorBox.hasAttribute("data-server-error")) linkError(textarea, true);

  // Validation events
  textarea.addEventListener("input", () => {
    updateCounters();
    const state = dirtyState.get(textarea) || { hasInteracted: false, hasBlurred: false };
    state.hasInteracted = true;
    dirtyState.set(textarea, state);

    applyCustomValidity();
    if (textarea.validity.valid) {
      clearError();
      if (state.hasBlurred && !supportsUserInvalid) textarea.classList.add("user-valid-fallback");
    } else if (state.hasBlurred) {
      syncValidationState(false);
    }
  });

  textarea.addEventListener("blur", () => {
    const state = dirtyState.get(textarea) || { hasInteracted: false, hasBlurred: false };
    state.hasBlurred = true;
    dirtyState.set(textarea, state);
    if (state.hasInteracted) syncValidationState(true);
  });

  textarea.addEventListener("invalid", () => {
    dirtyState.set(textarea, { hasInteracted: true, hasBlurred: true });
    syncValidationState(false);
  });

  // IME-safe Ctrl+Enter / Cmd+Enter submit shortcut
  textarea.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    dirtyState.set(textarea, { hasInteracted: true, hasBlurred: true });

    if (!syncValidationState(false)) {
      textarea.focus();
      return;
    }

    const subject = subjectInput ? subjectInput.value.trim() : "";
    const email = textarea.value.trim();
    const labelSpan = submitBtn.querySelector("span");
    const originalText = labelSpan ? labelSpan.textContent : submitBtn.textContent;

    submitBtn.disabled = true;
    if (labelSpan) labelSpan.textContent = "Analyzing...";

    try {
      const response = await fetch("/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, email })
      });

      const payload = await response.json();
      if (!response.ok) {
        showError(payload.error || "Unable to analyze this email.", true);
        textarea.focus();
        return;
      }

      clearError();
      renderPrediction(payload, subject, email);
      recordScan(subject, email, payload);
    } catch (_err) {
      showError("Network error. Please make sure the server is running and try again.", true);
    } finally {
      submitBtn.disabled = false;
      if (labelSpan) labelSpan.textContent = originalText;
    }
  });

  clearBtn?.addEventListener("click", () => {
    if (subjectInput) subjectInput.value = "";
    textarea.value = "";
    textarea.setCustomValidity("");
    dirtyState.delete(textarea);
    textarea.classList.remove("user-valid-fallback");
    clearError();
    updateCounters();
    renderEmptyState();
    textarea.focus();
  });

  copyReportBtn?.addEventListener("click", async () => {
    if (!lastReportText) return;
    try {
      await navigator.clipboard.writeText(lastReportText);
      copyReportBtn.textContent = "Copied!";
      announce("Analysis report copied to clipboard.");
      setTimeout(() => {
        copyReportBtn.textContent = "Copy Report";
      }, 1800);
    } catch (_err) {
      announce("Unable to copy report automatically.");
    }
  });

  clearHistoryBtn?.addEventListener("click", () => {
    saveHistory([]);
    renderHistory();
    announce("Recent scan history cleared.");
  });

  document.querySelectorAll("[data-sample]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-sample");
      const sample = SAMPLES[key];
      if (!sample) return;
      if (subjectInput) subjectInput.value = sample.subject;
      textarea.value = sample.email;
      textarea.setCustomValidity("");
      dirtyState.set(textarea, { hasInteracted: true, hasBlurred: false });
      clearError();
      updateCounters();
      form.requestSubmit();
    });
  });
})();
