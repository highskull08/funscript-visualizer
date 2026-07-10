(function () {
  "use strict";

  const PLUGIN_ID = "funscript-visualizer";
  const BUTTON_ID = "fsv-nav-button";
  const PANEL_ID = "fsv-panel";

  let currentSceneId = null;
  let currentFunscript = null;
  let animationFrameId = null;

  console.log("[FunscriptVisualizer] loaded");

  function getSceneIdFromUrl() {
    const match = window.location.pathname.match(/\/scenes\/(\d+)/);
    return match ? match[1] : null;
  }

  async function graphql(query, variables = {}) {
    const res = await fetch("/graphql", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      credentials: "include",
      body: JSON.stringify({
        query,
        variables,
      }),
    });

    if (!res.ok) {
      throw new Error(`GraphQL HTTP error ${res.status}`);
    }

    const json = await res.json();

    if (json.errors && json.errors.length > 0) {
      throw new Error(json.errors.map((e) => e.message).join("\n"));
    }

    return json.data;
  }

  async function fetchSceneInfo(sceneId) {
    const query = `
      query FunscriptVisualizerFindScene($id: ID!) {
        findScene(id: $id) {
          id
          title
          interactive
          paths {
            funscript
          }
        }
      }
    `;

    const data = await graphql(query, { id: sceneId });
    return data.findScene;
  }

  async function fetchFunscript(funscriptUrl) {
    const res = await fetch(funscriptUrl, {
      credentials: "include",
    });

    if (!res.ok) {
      throw new Error(`Impossible de charger le funscript: HTTP ${res.status}`);
    }

    const script = await res.json();

    if (!script.actions || !Array.isArray(script.actions)) {
      throw new Error("Funscript invalide: champ actions manquant.");
    }

    script.actions.sort((a, b) => a.at - b.at);
    return script;
  }

  function findSceneTabsContainer() {
    const navs = Array.from(document.querySelectorAll("ul.nav, nav, .nav-tabs, .nav"));
    return navs.find((nav) => {
      const text = nav.textContent || "";
      return (
        text.includes("Details") &&
        text.includes("History") &&
        text.includes("Edit")
      );
    });
  }

  function createButton() {
    const li = document.createElement("li");
    li.className = "nav-item";
    li.id = BUTTON_ID;

    const a = document.createElement("a");
    a.className = "nav-link fsv-nav-button";
    a.textContent = "Visualisation";
    a.href = "#";
    a.addEventListener("click", async (event) => {
      event.preventDefault();
      await togglePanel();
    });

    li.appendChild(a);
    return li;
  }

  function ensureButtonExists() {
    if (document.getElementById(BUTTON_ID)) return;

    const tabs = findSceneTabsContainer();
    if (!tabs) return;

    tabs.appendChild(createButton());
  }

  function removeButtonAndPanel() {
    const button = document.getElementById(BUTTON_ID);
    if (button) button.remove();

    const panel = document.getElementById(PANEL_ID);
    if (panel) panel.remove();

    stopAnimation();
    currentFunscript = null;
  }

  function getPanelInsertionTarget() {
    const tabs = findSceneTabsContainer();
    if (!tabs) return null;

    return tabs.parentElement || tabs;
  }

  function createPanel() {
    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.className = "fsv-hidden";

    panel.innerHTML = `
      <div class="fsv-title">Visualisation funscript</div>
      <div class="fsv-visualizer">
        <div class="fsv-center-line"></div>
        <div class="fsv-moving-bar" style="top: 50%;"></div>
      </div>
      <div class="fsv-info">
        En attente de lecture vidéo...
      </div>
    `;

    const target = getPanelInsertionTarget();
    if (target) {
      target.insertAdjacentElement("afterend", panel);
    }

    return panel;
  }

  function ensurePanelExists() {
    return document.getElementById(PANEL_ID) || createPanel();
  }

  async function togglePanel() {
    const panel = ensurePanelExists();
    if (!panel) return;

    const hidden = panel.classList.contains("fsv-hidden");

    if (hidden) {
      panel.classList.remove("fsv-hidden");

      if (!currentFunscript) {
        await loadCurrentFunscript();
      }

      startAnimation();
    } else {
      panel.classList.add("fsv-hidden");
      stopAnimation();
    }
  }

  async function loadCurrentFunscript() {
    const sceneId = getSceneIdFromUrl();
    if (!sceneId) return;

    const scene = await fetchSceneInfo(sceneId);

    if (!scene || !scene.interactive || !scene.paths || !scene.paths.funscript) {
      throw new Error("Aucun funscript associé à cette scène.");
    }

    currentFunscript = await fetchFunscript(scene.paths.funscript);

    const info = document.querySelector("#fsv-panel .fsv-info");
    if (info) {
      info.textContent = `${currentFunscript.actions.length} actions chargées.`;
    }
  }

  function getVideoElement() {
    return document.querySelector("video");
  }

  function getPositionAtMs(actions, ms) {
    if (!actions || actions.length === 0) return 50;

    if (ms <= actions[0].at) return actions[0].pos;
    if (ms >= actions[actions.length - 1].at) {
      return actions[actions.length - 1].pos;
    }

    let low = 0;
    let high = actions.length - 1;

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);

      if (actions[mid].at < ms) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    const prev = actions[Math.max(0, low - 1)];
    const next = actions[Math.min(actions.length - 1, low)];

    if (!prev || !next || prev.at === next.at) return next.pos;

    const ratio = (ms - prev.at) / (next.at - prev.at);
    return prev.pos + (next.pos - prev.pos) * ratio;
  }

  function updateVisualizer() {
    const panel = document.getElementById(PANEL_ID);
    const bar = document.querySelector("#fsv-panel .fsv-moving-bar");
    const info = document.querySelector("#fsv-panel .fsv-info");
    const video = getVideoElement();

    if (!panel || panel.classList.contains("fsv-hidden")) {
      stopAnimation();
      return;
    }

    if (!currentFunscript || !bar) {
      animationFrameId = requestAnimationFrame(updateVisualizer);
      return;
    }

    if (!video) {
      if (info) {
        info.innerHTML = `<span class="fsv-error">Aucune balise vidéo trouvée.</span>`;
      }
      animationFrameId = requestAnimationFrame(updateVisualizer);
      return;
    }

    const ms = video.currentTime * 1000;
    const pos = getPositionAtMs(currentFunscript.actions, ms);

    /**
     * Funscript pos: 0 = bas, 100 = haut.
     * CSS top: 0% = haut, 100% = bas.
     * Donc on inverse.
     */
    const top = 100 - pos;

    bar.style.top = `${top}%`;

    if (info) {
      const state = video.paused ? "pause" : "lecture";
      info.textContent = `Temps: ${video.currentTime.toFixed(2)}s | Position: ${Math.round(pos)} | État: ${state}`;
    }

    animationFrameId = requestAnimationFrame(updateVisualizer);
  }

  function startAnimation() {
    stopAnimation();
    animationFrameId = requestAnimationFrame(updateVisualizer);
  }

  function stopAnimation() {
    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    }
  }

  async function refreshForCurrentScene() {
    const sceneId = getSceneIdFromUrl();

    if (!sceneId) {
      currentSceneId = null;
      removeButtonAndPanel();
      return;
    }

    if (sceneId === currentSceneId && document.getElementById(BUTTON_ID)) {
      return;
    }

    currentSceneId = sceneId;
    removeButtonAndPanel();

    try {
      const scene = await fetchSceneInfo(sceneId);

      if (scene && scene.interactive && scene.paths && scene.paths.funscript) {
        ensureButtonExists();
      }
    } catch (err) {
      console.error("[FunscriptVisualizer] erreur scène:", err);
    }
  }

  function watchUrlChanges() {
    let lastUrl = location.href;

    const observer = new MutationObserver(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        setTimeout(refreshForCurrentScene, 300);
      } else {
        setTimeout(refreshForCurrentScene, 100);
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    window.addEventListener("popstate", () => {
      setTimeout(refreshForCurrentScene, 300);
    });
  }

  function init() {
    refreshForCurrentScene();
    watchUrlChanges();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();