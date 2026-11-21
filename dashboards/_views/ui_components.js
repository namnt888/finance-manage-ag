/**
 * Shared Obsidian Finance OS UI Components
 * Reusable Searchable Autocomplete Dropdown with Avatar/Logo support
 */
function foldVi(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderAvatarHtml(img, label, size = 20) {
  if (img) {
    return `<img src="${escHtml(img)}" style="width:${size}px;height:${size}px;border-radius:4px;object-fit:contain;background:#ffffff;padding:1px;flex-shrink:0;border:1px solid var(--background-modifier-border);" onerror="this.style.display='none'" />`;
  }
  const ch = String(label || "?").replace(/^[^a-zA-Z0-9À-ỹ]+/, "").slice(0, 1).toUpperCase() || "•";
  return `<span style="width:${size}px;height:${size}px;border-radius:4px;background:var(--interactive-accent);color:var(--text-on-accent);display:inline-flex;align-items:center;justify-content:center;font-size:${Math.max(10, size - 8)}px;font-weight:700;flex-shrink:0;">${escHtml(ch)}</span>`;
}

function injectAutocompleteStyles() {
  if (document.getElementById("fin-ac-styles")) return;
  const st = document.createElement("style");
  st.id = "fin-ac-styles";
  st.textContent = `
    .fin-ac-wrap { position: relative; display: inline-flex; flex-direction: column; min-width: 150px; }
    .fin-ac-trigger {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      height: 32px; padding: 0 10px; border-radius: 7px; cursor: pointer;
      background: var(--background-primary); border: 1px solid var(--background-modifier-border);
      color: var(--text-normal); font-size: 12.5px; font-weight: 600; width: 100%; box-sizing: border-box;
    }
    .fin-ac-trigger:hover { border-color: var(--interactive-accent); }
    .fin-ac-trigger.fin-ac-active {
      border: 2px solid var(--interactive-accent);
      background: color-mix(in srgb, var(--interactive-accent) 12%, var(--background-primary));
      font-weight: 800;
      color: var(--interactive-accent);
    }
    .fin-ac-val { display: inline-flex; align-items: center; gap: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .fin-ac-pop {
      display: none; position: absolute; top: calc(100% + 4px); left: 0; min-width: 230px; max-width: 320px; width: 100%;
      z-index: 9999; background: var(--background-primary); border: 1px solid var(--interactive-accent);
      border-radius: 9px; box-shadow: 0 8px 24px rgba(0,0,0,0.22); padding: 6px;
    }
    .fin-ac-pop.open { display: block; }
    .fin-ac-search {
      width: 100%; box-sizing: border-box; padding: 6px 8px; margin-bottom: 6px;
      border-radius: 6px; border: 1px solid var(--background-modifier-border);
      background: var(--background-secondary); color: var(--text-normal); font-size: 12px; outline: none;
    }
    .fin-ac-list { max-height: 240px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
    .fin-ac-opt {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 6px 8px; border-radius: 6px; cursor: pointer; font-size: 12.5px;
    }
    .fin-ac-opt:hover, .fin-ac-opt.selected { background: var(--background-modifier-hover); }
    .fin-ac-opt.selected { font-weight: 700; color: var(--interactive-accent); }
    .fin-ac-opt-left { display: flex; align-items: center; gap: 7px; overflow: hidden; }
    .fin-ac-opt-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .fin-ac-opt-sub { font-size: 10.5px; color: var(--text-muted); flex-shrink: 0; }
    .fin-float-tip {
      position: fixed; background: #0f172a; color: #f8fafc; padding: 5px 9px;
      border-radius: 6px; font-size: 11.5px; font-weight: 600; white-space: nowrap;
      z-index: 99999; pointer-events: none; box-shadow: 0 6px 18px rgba(0,0,0,0.45);
      border: 1px solid rgba(148,163,184,0.35);
    }
    .fin-search-box {
      flex: 1; min-width: 190px; height: 32px; box-sizing: border-box;
      display: flex; align-items: center; gap: 6px;
      background: var(--background-primary); border: 1.5px solid var(--interactive-accent);
      border-radius: 7px; padding: 0 8px 0 10px;
    }
    .fin-search-box input {
      border: none !important; background: transparent !important; width: 100%; height: 100%;
      font-size: 12.5px; color: var(--text-normal); outline: none; box-shadow: none !important; padding: 0;
    }
    .fin-clear-btn {
      display: none; align-items: center; justify-content: center; flex-shrink: 0;
      width: 18px; height: 18px; padding: 0; border-radius: 50%; border: none;
      background: rgba(148,163,184,0.22); color: var(--text-muted); cursor: pointer;
      transition: background 0.15s ease, color 0.15s ease, transform 0.12s ease;
    }
    .fin-clear-btn.visible { display: inline-flex; }
    .fin-clear-btn:hover { background: rgba(225,29,72,0.16); color: #e11d48; transform: scale(1.06); }
  `;
  document.head.appendChild(st);
}

const CLEAR_ICON_SVG = `<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5"/></svg>`;

function bindFloatingTooltips(container) {
  if (!container) return;
  injectAutocompleteStyles();
  const hideTip = () => document.querySelectorAll(".fin-float-tip").forEach((el) => el.remove());
  container.querySelectorAll(".fin-tip[data-tip], .ep-tip[data-tip]").forEach((el) => {
    if (el.dataset.finTipBound === "1") return;
    el.dataset.finTipBound = "1";
    el.addEventListener("mouseenter", () => {
      hideTip();
      const text = el.getAttribute("data-tip");
      if (!text) return;
      const tip = document.createElement("div");
      tip.className = "fin-float-tip";
      tip.textContent = text;
      document.body.appendChild(tip);
      const r = el.getBoundingClientRect();
      const tr = tip.getBoundingClientRect();
      let top = r.top - tr.height - 6;
      if (top < 6) top = r.bottom + 6;
      let left = r.left + r.width / 2 - tr.width / 2;
      left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, left));
      tip.style.top = `${top}px`;
      tip.style.left = `${left}px`;
    });
    el.addEventListener("mouseleave", hideTip);
    el.addEventListener("mousedown", hideTip);
    el.addEventListener("click", hideTip);
  });
}

function createAutocompleteSelect({ options = [], value = "", defaultValue = undefined, placeholder = "Chọn...", width = "180px", showAvatar = false, tooltipPrefix = "", onChange = null } = {}) {
  injectAutocompleteStyles();
  let currentOptions = Array.isArray(options) ? [...options] : [];
  let currentValue = value;
  const defVal = defaultValue !== undefined ? defaultValue : (currentOptions[0]?.value ?? "");

  const wrap = document.createElement("div");
  wrap.className = "fin-ac-wrap";
  if (width) wrap.style.minWidth = width;

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "fin-ac-trigger";

  const pop = document.createElement("div");
  pop.className = "fin-ac-pop";
  const search = document.createElement("input");
  search.type = "text";
  search.className = "fin-ac-search";
  search.placeholder = `🔍 ${placeholder}`;
  const list = document.createElement("div");
  list.className = "fin-ac-list";
  pop.appendChild(search);
  pop.appendChild(list);

  wrap.appendChild(trigger);
  wrap.appendChild(pop);

  function renderTrigger() {
    const found = currentOptions.find((o) => String(o.value) === String(currentValue));
    const lbl = found ? found.label : (placeholder || "—");
    const isNonDefault = String(currentValue) !== String(defVal);
    trigger.classList.toggle("fin-ac-active", isNonDefault);
    const tipStr = tooltipPrefix ? `${tooltipPrefix}: ${lbl}` : lbl;
    trigger.classList.add("fin-tip");
    trigger.setAttribute("data-tip", tipStr);
    const avatar = showAvatar && found ? renderAvatarHtml(found.img, found.label, 18) : "";
    trigger.innerHTML = `<span class="fin-ac-val">${avatar}<span>${escHtml(lbl)}</span></span><span style="opacity:0.6;font-size:10px;">▾</span>`;
  }

  function renderList(filterText = "") {
    const q = foldVi(filterText);
    const matched = currentOptions.filter((o) => {
      if (!q) return true;
      return foldVi(`${o.label} ${o.sublabel || ""} ${o.value}`).includes(q);
    });
    if (!matched.length) {
      list.innerHTML = `<div style="padding:8px;font-size:12px;color:var(--text-muted);text-align:center;">Không tìm thấy kết quả</div>`;
      return;
    }
    list.innerHTML = "";
    for (const opt of matched) {
      const row = document.createElement("div");
      row.className = `fin-ac-opt ${String(opt.value) === String(currentValue) ? "selected" : ""}`;
      const avatar = showAvatar ? renderAvatarHtml(opt.img, opt.label, 20) : "";
      const sub = opt.sublabel ? `<span class="fin-ac-opt-sub">${escHtml(opt.sublabel)}</span>` : "";
      row.innerHTML = `<span class="fin-ac-opt-left">${avatar}<span class="fin-ac-opt-lbl">${escHtml(opt.label)}</span></span>${sub}`;
      row.onclick = (e) => {
        e.stopPropagation();
        currentValue = opt.value;
        pop.classList.remove("open");
        renderTrigger();
        if (typeof onChange === "function") onChange(currentValue, opt);
      };
      list.appendChild(row);
    }
  }

  trigger.onclick = (e) => {
    e.stopPropagation();
    const isOpen = pop.classList.contains("open");
    document.querySelectorAll(".fin-ac-pop.open").forEach((el) => el.classList.remove("open"));
    if (!isOpen) {
      pop.classList.add("open");
      search.value = "";
      renderList("");
      setTimeout(() => search.focus(), 10);
    }
  };

  search.oninput = (e) => renderList(e.target.value);
  search.onclick = (e) => e.stopPropagation();

  const onDocClick = () => pop.classList.remove("open");
  document.addEventListener("click", onDocClick);

  renderTrigger();
  bindFloatingTooltips(wrap);

  return {
    el: wrap,
    getValue: () => currentValue,
    setValue: (v) => {
      currentValue = v;
      renderTrigger();
    },
    setOptions: (newOpts, newVal) => {
      currentOptions = Array.isArray(newOpts) ? [...newOpts] : [];
      if (newVal !== undefined) currentValue = newVal;
      renderTrigger();
    },
  };
}

return { createAutocompleteSelect, renderAvatarHtml, foldVi, escHtml, bindFloatingTooltips, CLEAR_ICON_SVG };
