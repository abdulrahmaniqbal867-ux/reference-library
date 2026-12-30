// ============================================================
// Reference Library — application logic
// Depends on: window.RL (data layer, js/data.js) + window.SEED (js/data-seed.js)
// Preserves the original dark, visual-first design language.
// ============================================================

(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  // Dashed keys (data-*, aria-*) must become HTML attributes, not expando
  // properties, or [data-cat] selectors and dataset.* won't work.
  const el = (t, p = {}, ...k) => {
    const e = document.createElement(t);
    for (const [key, val] of Object.entries(p)) {
      if (val == null) continue;
      if (key.includes("-")) e.setAttribute(key, val);
      else e[key] = val;
    }
    // Node.append turns null/undefined into the literal string "null"
    e.append(...k.filter((x) => x != null));
    return e;
  };
  const RL = window.RL;
  const toastEl = $("#toast");
  let toastT;
  const toast = (m) => {
    toastEl.textContent = m;
    toastEl.hidden = false;
    clearTimeout(toastT);
    toastT = setTimeout(() => (toastEl.hidden = true), 3000);
  };
  const shapeOf = (i) => {
    const r = i.width && i.height ? i.width / i.height : 1;
    return r > 1.15 ? "wide" : r < 0.87 ? "tall" : "square";
  };

  // ---- state ----
  const state = {
    cats: [], catsByName: {},
    collections: [],
    view: "all",           // all | favs | archived | bin | collection:<id> | cat:<slug> | tools | storage
    type: "", shape: "", q: "",
    sort: "order",         // order | newest | oldest | alpha | viewed
    selected: new Set(),
    activeRefs: [],
    current: null,         // item open in viewer
  };

  const catName = (slug) => state.catsByName[slug] || slug || "";

  // ============================================================
  // SIDEBAR
  // ============================================================
  function renderSidebar() {
    const side = $("#side");
    const mainCats = state.cats.filter((c) => !c.parent);
    const subs = (p) => state.cats.filter((c) => c.parent === p);
    const count = (slug) => state.activeRefs.filter((i) => i.category === slug || i.subcategory === slug).length;

    const navBtn = (label, key, n, cls = "nav") =>
      el("button", { className: cls, "data-view": key, onclick: () => setView(key) },
        el("span", { textContent: label }),
        n != null ? el("span", { textContent: n }) : document.createElement("span"));

    side.replaceChildren(
      el("div", { className: "brand" }, "Reference Library"),
      el("div", { className: "mode" }, RL.mode === "cloud" ? "Cloud mode" : "Local demo · data not persisted to cloud"),
      el("button", { className: "btn upload-main", onclick: () => openUpload() }, "+ Add reference"),

      el("div", { className: "group" }, "Library"),
      navBtn("Everything", "all", state.activeRefs.length || null),
      navBtn("Favourites", "favs"),
      navBtn("Inspiration tools", "tools"),
      navBtn("Collections", "croot"),
      navBtn("Archive", "archived"),
      navBtn("Recycle bin", "bin"),
      navBtn("Storage", "storage"),
    );

    // collections
    if (state.collections.length) {
      const col = el("div", { className: "group" }, "Collections");
      side.append(col);
      state.collections.forEach((c) => col.append(navBtn("  " + c.name, "collection:" + c.id)));
    }

    // main categories + their subs (each main-group has its own +Add button)
    mainCats.forEach((c) => {
      const g = el("div", { className: "group", "data-cat": c.slug },
        c.name,
        el("button", { className: "add-inline", title: "Add to " + c.name, "aria-label": "Add to " + c.name, onclick: () => openUpload(c.slug) }, "+"));
      side.append(g, navBtn(c.name, "cat:" + c.slug, count(c.slug)));
      subs(c.slug).forEach((s) => side.append(navBtn("   " + s.name, "cat:" + s.slug, count(s.slug), "nav sub")));
    });

    $$(".nav").forEach((b) => b.setAttribute("aria-current", String(b.dataset.view === state.view)));
  }

  function setView(v) {
    if (v === "croot") v = state.collections[0] ? "collection:" + state.collections[0].id : "all";
    state.view = v;
    state.selected.clear();
    if (document.body.classList.contains("drawer")) document.body.classList.remove("drawer");
    load();
  }

  // ============================================================
  // LOAD + RENDER
  // ============================================================
  async function load() {
    state.cats = await RL.getCategories();
    state.catsByName = Object.fromEntries(state.cats.map((c) => [c.slug, c.name]));
    state.collections = (await RL.listCollections()) || [];

    let base;
    if (state.view === "bin") base = await RL.binList();
    else if (state.view === "archived") base = await RL.archivedList();
    else if (state.view === "favs") base = await RL.favList();
    else if (state.view.startsWith("collection:")) {
      const ids = await RL.collectionItems(state.view.split(":")[1]);
      base = (await Promise.all(ids.map(RL.getReference))).filter(Boolean);
    } else if (state.view.startsWith("cat:")) {
      const slug = state.view.split(":")[1];
      const c = state.cats.find((x) => x.slug === slug);
      const filter = c?.parent ? { category: c.parent, subcategory: slug } : { category: slug };
      base = await RL.listReferences(filter);
    } else base = await RL.listReferences({});

    if (state.sort === "viewed") {
      try { state.viewOrder = await RL.recentlyViewed(500); } catch { state.viewOrder = []; }
    }
    state.activeRefs = applyFilters(base);
    renderSidebar();
    renderMain();
  }

  function applyFilters(base) {
    let list = base;
    if (state.type) list = list.filter((i) => i.type === state.type);
    if (state.shape) list = list.filter((i) => shapeOf(i) === state.shape);
    if (state.q) {
      const w = state.q.toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter((i) => {
        const hay = (i.title + " " + (i.description || "") + " " + (i.tags || []).join(" ") + " " + catName(i.category) + " " + catName(i.subcategory || "")).toLowerCase();
        return w.every((x) => hay.includes(x));
      });
    }
    return sortList(list);
  }

  function sortList(list) {
    const a = [...list];
    const order = state.cats.map((c) => c.slug);
    switch (state.sort) {
      case "oldest": a.sort((x, y) => (x.created_at || 0) - (y.created_at || 0)); break;
      case "newest": a.sort((x, y) => (y.created_at || 0) - (x.created_at || 0)); break;
      case "alpha": a.sort((x, y) => x.title.localeCompare(y.title)); break;
      case "viewed": {
        const rv = state.viewOrder || [];
        a.sort((x, y) => (rv.indexOf(x.id) === -1 ? 1e9 : rv.indexOf(x.id)) - (rv.indexOf(y.id) === -1 ? 1e9 : rv.indexOf(y.id)));
        break;
      }
      default: a.sort((x, y) => order.indexOf(x.category) - order.indexOf(y.category));
    }
    return a;
  }

  function renderMain() {
    const key = state.view.split(":")[0];
    const title =
      key === "all" ? "Everything"
      : key === "favs" ? "Favourites"
      : key === "archived" ? "Archive"
      : key === "bin" ? "Recycle bin"
      : key === "tools" ? "Inspiration tools"
      : key === "storage" ? "Storage"
      : key === "collection" ? state.collections?.find((c) => c.id === state.view.split(":")[1])?.name || "Collection"
      : catName(state.view.split(":")[1]) || "Library";

    const bulk = state.selected.size ? el("div", { className: "bulk" },
      el("span", { textContent: state.selected.size + " selected" }),
      el("button", { className: "btn sm", onclick: promptMove }, "Move to…"),
      el("button", { className: "btn sm", onclick: doArchive }, "Archive"),
      el("button", { className: "btn sm danger", onclick: doBin }, "Move to bin"),
    ) : null;

    // bin view: restore / permanent-delete act on the current selection
    const binActions = state.view === "bin" ? el("div", { className: "acts", style: "margin-left:auto" },
      el("button", { className: "btn sm", onclick: restoreFromBin }, "Restore"),
      el("button", { className: "btn sm danger", onclick: permanentDeleteSelected }, "Delete forever"),
    ) : null;

    const topbar = el("div", { className: "topbar" }, el("h1", { textContent: title }), bulk, binActions);
    $("#topbarHost").replaceChildren(topbar);

    const body = $("#bodyHost");
    body.replaceChildren();
    if (state.view === "tools") return renderTools(body);
    if (state.view === "storage") return renderStorage(body);
    renderGrid();
  }

  function renderGrid() {
    const grid = el("div", { className: "grid" });
    if (!state.activeRefs.length) {
      grid.append(el("p", { className: "empty" }, state.view === "favs" ? "No favourites yet. Star any reference to add it here." : "Nothing here."));
      $("#bodyHost").append(grid);
      return;
    }
    state.activeRefs.forEach((i) => grid.append(renderTile(i)));
    $("#bodyHost").append(grid);
  }

  function renderTile(i) {
    const r = (i.width && i.height ? i.width / i.height : 1).toFixed(4);
    const img = el("img", { src: i.media_path, alt: i.title || "reference", loading: "lazy" });
    const open = el("button", { className: "open", "aria-label": "Open " + (i.title || "reference"), onclick: () => openViewer(i) }, img);
    const fav = el("button", { className: "fav", "aria-label": "Toggle favourite", "aria-pressed": String(!!i.is_favourite), textContent: "★", onclick: (e) => { e.stopPropagation(); toggleFav(i); } });
    const chk = el("input", { type: "checkbox", className: "chk", "aria-label": "Select " + (i.title || "reference"), onchange: (e) => { e.target.checked ? state.selected.add(i.id) : state.selected.delete(i.id); renderMain(); } });
    if (state.selected.has(i.id)) chk.checked = true;

    const t = el("div", { className: "tile", draggable: "true", "data-id": i.id }, open, fav, chk,
      el("div", { className: "cap" },
        i.title || "",
        el("small", { textContent: catName(i.category) + (i.subcategory ? " · " + catName(i.subcategory) : "") })));
    t.style.setProperty("--r", r);
    t.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-ref", i.id); e.dataTransfer.effectAllowed = "move"; t.classList.add("dragging"); });
    t.addEventListener("dragend", () => t.classList.remove("dragging"));

    if (i.type === "video") {
      t.append(el("span", { className: "dur" }, "▶ " + (i.duration || 0) + "s"));
      t.onpointerenter = (e) => { if (e.pointerType !== "mouse" || matchMedia("(prefers-reduced-motion:reduce)").matches) return; playVideo(t, i); };
      t.onpointerleave = stopVideo;
    }
    return t;
  }

  let playing = null;
  function playVideo(t, i) {
    stopVideo();
    const v = el("video", { src: i.media_path, poster: i.poster_path || "", muted: true, loop: true, playsInline: true });
    const img = t.querySelector(".open img");
    if (img) img.style.opacity = 0;
    t.querySelector(".open").append(v);
    playing = v;
    v.play().catch(() => {});
  }
  function stopVideo() {
    playing?.remove();
    playing = null;
    $$(".tile img").forEach((im) => (im.style.opacity = 1));
  }

  // ---- drag & drop references into a category group ----
  // Delegation on #side so the handlers survive re-renders of the sidebar.
  let dndTarget = null;
  function initDnd() {
    const side = $("#side");
    side.addEventListener("dragover", (e) => {
      if (!e.dataTransfer.types.includes("text/x-ref")) return;
      e.preventDefault();
      const g = e.target.closest(".group[data-cat]");
      if (g !== dndTarget) { dndTarget?.classList.remove("drop-target"); dndTarget = g; g?.classList.add("drop-target"); }
    });
    side.addEventListener("dragleave", (e) => {
      if (e.target.closest(".group[data-cat]") === dndTarget) { dndTarget?.classList.remove("drop-target"); dndTarget = null; }
    });
    side.addEventListener("drop", async (e) => {
      e.preventDefault();
      const g = e.target.closest(".group[data-cat]");
      const id = e.dataTransfer.getData("text/x-ref");
      g?.classList.remove("drop-target");
      dndTarget = null;
      if (!id || !g) return;
      try {
        await RL.moveReferences([id], g.dataset.cat, null);
        toast("Moved to " + catName(g.dataset.cat));
        load();
      } catch (err) { toast("Move failed: " + err.message); }
    });
  }

  // ============================================================
  // ACTIONS
  // ============================================================
  async function toggleFav(i) {
    const v = !i.is_favourite;
    try {
      await RL.toggleFav(i.id, v);
    } catch (e) { toast("Favourite update failed: " + e.message); return; }
    i.is_favourite = v;
    const tile = document.querySelector(`.tile[data-id="${i.id}"] .fav`);
    if (tile) tile.setAttribute("aria-pressed", String(v));
    if (state.current?.id === i.id) $("#fave").textContent = v ? "Remove favourite" : "Add to favourites";
    if (state.view === "favs") load();
    else { renderSidebar(); toast(v ? "Added to favourites" : "Removed from favourites"); }
  }

  async function doArchive() {
    const ids = [...state.selected];
    try { await RL.archiveReferences(ids, true); } catch (e) { return toast("Archive failed: " + e.message); }
    state.selected.clear();
    toast(ids.length + " archived");
    load();
  }

  async function doBin() {
    const ids = [...state.selected];
    if (!confirm("Move " + ids.length + " reference(s) to the recycle bin? They can be restored later.")) return;
    try { await RL.binReferences(ids); } catch (e) { return toast("Move to bin failed: " + e.message); }
    state.selected.clear();
    toast(ids.length + " moved to the recycle bin");
    load();
  }

  function promptMove() {
    const ids = [...state.selected];
    const slugs = state.cats.filter((c) => !c.parent).map((c) => c.slug);
    const pick = prompt("Move to which category? Enter a slug.\nAvailable: " + slugs.join(", "));
    if (!pick) return;
    const slug = pick.trim().split(",")[0].trim();
    if (!slugs.includes(slug)) return toast("Unknown category: " + slug);
    RL.moveReferences(ids, slug, null).then(() => {
      state.selected.clear();
      toast("Moved to " + catName(slug));
      load();
    }).catch((e) => toast("Move failed: " + e.message));
  }

  // bin / archive views: restore + permanent delete
  async function restoreFromBin() {
    const ids = [...state.selected];
    if (!ids.length) return toast("Select at least one reference to restore.");
    try {
      await RL.restoreReferences(ids);
      state.selected.clear();
      toast(ids.length + " restored");
      load();
    } catch (e) { toast("Restore failed: " + e.message); }
  }
  async function permanentDeleteSelected() {
    const ids = [...state.selected];
    if (!ids.length) return toast("Select at least one reference to delete.");
    if (!confirm("Permanently delete " + ids.length + " reference(s)?\nThis removes the database rows and their media files. This cannot be undone.")) return;
    try {
      await RL.permanentDelete(ids);
      state.selected.clear();
      toast(ids.length + " permanently deleted");
      load();
    } catch (e) { toast("Permanent delete failed: " + e.message); }
  }

  // ============================================================
  // VIEWER
  // ============================================================
  async function openViewer(i) {
    state.current = i;
    try { await RL.recordView(i.id); } catch {}
    const stage = $("#stage");
    stage.replaceChildren(i.type === "video"
      ? el("video", { src: i.media_path, poster: i.poster_path || "", controls: true, loop: true, autoplay: true, muted: true, playsInline: true })
      : el("img", { src: i.media_path, alt: i.title || "" }));
    $("#cap").textContent = i.title || "Untitled";
    $("#meta").textContent = catName(i.category) + (i.subcategory ? " · " + catName(i.subcategory) : "") + (i.width ? " · " + i.width + "×" + i.height : "");
    $("#note").value = i.description || "";
    $("#note").oninput = (e) => RL.setNote(i.id, e.target.value || null).catch(() => {});
    $("#file").textContent = i.media_path || "";
    $("#fave").textContent = i.is_favourite ? "Remove favourite" : "Add to favourites";
    $("#fave").onclick = () => toggleFav(i);
    $("#rep").onclick = () => replaceMedia(i);
    $("#arch").onclick = async () => {
      try { await RL.archiveReferences([i.id], !i.is_archived); toast(i.is_archived ? "Restored from archive" : "Archived"); } catch (e) { toast("Archive failed: " + e.message); }
      state.current = null;
      $("#box").close();
      load();
    };
    $("#bin").onclick = async () => {
      if (!confirm("Move this reference to the recycle bin?")) return;
      try { await RL.binReferences([i.id]); toast("Moved to recycle bin"); } catch (e) { toast("Failed: " + e.message); }
      state.current = null;
      $("#box").close();
      load();
    };
    await renderCollAssign(i);
    // bin / archive actions inside viewer context
    $("#box").onclose = () => { state.current = null; $("#note").oninput = null; };
    $("#box").showModal();
  }

  async function renderCollAssign(i) {
    const cols = state.collections;
    const box = $("#collAssign");
    box.replaceChildren();
    if (!cols.length) {
      box.append(el("small", { textContent: "No collections yet — create one below." }));
      return;
    }
    const inColls = new Set();
    for (const c of cols) {
      const ids = await RL.collectionItems(c.id);
      if (ids.includes(i.id)) inColls.add(c.id);
    }
    cols.forEach((c) => {
      const on = inColls.has(c.id);
      box.append(el("label", { style: "display:flex;gap:8px;align-items:center;margin:4px 0;color:var(--fg)" },
        el("input", {
          type: "checkbox",
          ...(on ? { checked: true } : {}),
          onchange: async (e) => {
            try { e.target.checked ? await RL.addToCollection(c.id, i.id) : await RL.removeFromCollection(c.id, i.id); toast(e.target.checked ? "Added to " + c.name : "Removed from " + c.name); }
            catch (err) { toast("Collection update failed: " + err.message); }
          },
        }),
        c.name));
    });
  }

  $("#close").onclick = () => $("#box").close();

  function replaceMedia(ref) {
    const inp = el("input", { type: "file", accept: "image/*,video/*", style: "display:none" });
    document.body.append(inp);
    inp.onchange = async () => {
      const f = inp.files[0];
      inp.remove();
      if (!f) return;
      let dims = null;
      if (f.type.startsWith("image")) {
        dims = await new Promise((res) => { const im = new Image(); im.onload = () => res({ width: im.naturalWidth, height: im.naturalHeight }); im.onerror = () => res(null); im.src = URL.createObjectURL(f); });
      }
      if (!confirm("Replace the media for \"" + ref.title + "\"?\n\nThe reference keeps its ID, notes and collections. The old file is saved to replacement history and only deleted after the new one is uploaded successfully.")) return;
      try {
        const out = await RL.replaceMedia(ref, f, dims || {});
        ref.media_path = out.path;
        if (dims) { ref.width = dims.width; ref.height = dims.height; }
        toast("Media replaced — previous version kept in history");
        state.current = null;
        $("#box").close();
        load();
      } catch (e) { toast("Replace failed: " + e.message); }
    };
    inp.click();
  }

  // new collection
  $("#newColl").onclick = async () => {
    const name = prompt("New collection name");
    if (!name) return;
    try {
      const c = await RL.createCollection({ name, description: "" });
      state.collections.push(c);
      if (state.current) await RL.addToCollection(c.id, state.current.id);
      await renderCollAssign(state.current);
      renderSidebar();
      toast("Created collection: " + name);
    } catch (e) { toast("Could not create collection: " + e.message); }
  };

  // ============================================================
  // INSPIRATION TOOLS
  // ============================================================
  async function renderTools(out) {
    let tools;
    try { tools = await RL.listTools(); } catch (e) { tools = []; }
    tools.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    const grid = el("div", { className: "tool-grid" });
    tools.forEach((t) => {
      grid.append(el("a", { className: "tool-card", href: t.url, target: "_blank", rel: "noopener" },
        el("div", { className: "tool-logo" }, t.icon_url ? el("img", { src: t.icon_url, alt: t.name }) : (t.name?.[0] || "?")),
        el("div", { className: "tool-body" }, el("strong", { textContent: t.name || "Tool" }), el("small", { textContent: t.description || t.url })),
        el("div", { className: "tool-actions" },
          el("button", { className: "btn sm", onclick: (e) => editTool(e, t) }, "Edit"),
          el("button", { className: "btn sm danger", onclick: async (e) => {
            e.preventDefault();
            if (!confirm("Delete " + t.name + "?")) return;
            try { await RL.deleteTool(t.id); toast("Deleted " + t.name); renderTools(out); }
            catch (err) { toast("Delete failed: " + err.message); }
          } }, "Delete"),
        ),
      ));
    });
    out.append(grid, el("div", { className: "acts" }, el("button", { className: "btn", onclick: () => addTool(out) }, "+ Add tool")));
  }

  async function addTool(out) {
    const name = prompt("Tool name"); if (!name) return;
    const url = prompt("URL", "https://"); if (!url) return;
    const description = prompt("Short description", "") || "";
    try {
      await RL.addTool({ name, url, description });
      toast("Added " + name);
      renderTools(out);
    } catch (e) { toast("Add failed: " + e.message); }
  }

  async function editTool(e, t) {
    e.preventDefault();
    const name = prompt("Name", t.name); if (!name) return;
    const url = prompt("URL", t.url); if (!url) return;
    const description = prompt("Description", t.description || "") || "";
    try { await RL.updateTool(t.id, { name, url, description }); toast("Updated " + name); renderTools($("#bodyHost")); }
    catch (err) { toast("Update failed: " + err.message); }
  }

  // ============================================================
  // STORAGE MONITOR (real numbers only, never faked)
  // ============================================================
  async function renderStorage(out) {
    let s;
    try { s = await RL.storageStats(); } catch (e) { out.append(el("p", { className: "warn" }, "Could not read storage stats: " + e.message)); return; }
    const dl = el("dl");
    const row = (k, v) => dl.append(el("div", {}, el("dt", { textContent: k }), el("dd", { textContent: String(v) })));
    row("Total references", s.total);
    row("Images", s.images);
    row("Videos", s.videos);
    row("Data source", s.source === "cloud" ? "Supabase (live database)" : "Local demo (browser storage, not persisted to cloud)");
    out.append(dl);
  }

  // ============================================================
  // BULK UPLOAD + AI
  // ============================================================
  const queue = [];
  function openUpload(presetCat) {
    fillUpCat();
    $("#upCat").value = presetCat || "";
    $("#upTitle").textContent = presetCat ? "Add reference · " + catName(presetCat) : "Add reference";
    $("#upHint").textContent = "Pick a category, then drop or browse one or more files. Run AI on any item to get suggested subcategory, tags, style and dominant colours — you can override every field before saving. Low-confidence suggestions are flagged for review.";
    queue.length = 0;
    renderQueue();
    $("#up").showModal();
  }

  function fillUpCat() {
    const sel = $("#upCat");
    sel.replaceChildren(
      el("option", { value: "" }, "— choose category —"),
      ...state.cats.filter((c) => !c.parent).map((c) => el("option", { value: c.slug }, c.name))
    );
  }

  $("#btnUpload").onclick = () => openUpload();
  $("#upBrowse").onclick = () => $("#upFiles").click();
  $("#upFiles").onchange = (e) => addFiles([...e.target.files]);
  const drop = $("#upDrop");
  ["dragover", "dragenter"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("drag"); }));
  ["dragleave"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("drag")));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("drag"); addFiles([...e.dataTransfer.files]); });
  drop.onclick = () => $("#upFiles").click();
  $("#upClose").onclick = () => $("#up").close();

  function addFiles(files) {
    let added = 0;
    for (const f of files) {
      if (f.size > 500 * 1024 * 1024) { toast(f.name + " exceeds the 500MB limit and was skipped"); continue; }
      if (!/^(image|video)\//.test(f.type)) { toast(f.name + " is not an image or video and was skipped"); continue; }
      queue.push({ file: f, title: f.name.replace(/\.[^.]+$/, ""), category: $("#upCat").value, ai: null, url: URL.createObjectURL(f) });
      added++;
    }
    if (added) renderQueue();
  }

  function renderQueue() {
    const wrap = $("#upQueue");
    wrap.replaceChildren();
    queue.forEach((q, ix) => {
      const preview = q.file.type.startsWith("video")
        ? el("video", { src: q.url, muted: true, playsInline: true, controls: true })
        : el("img", { src: q.url, alt: q.file.name });
      const catSel = el("select", { "aria-label": "Category", onchange: (e) => (q.category = e.target.value) },
        ...state.cats.filter((c) => !c.parent).map((c) => { const o = el("option", { value: c.slug }, c.name); if (q.category === c.slug) o.selected = true; return o; }));
      wrap.append(el("div", { className: "up-item" },
        preview,
        el("div", { style: "display:grid;gap:6px" },
          el("input", { value: q.title, "aria-label": "Title", placeholder: "Title", oninput: (e) => (q.title = e.target.value) }),
          catSel,
          el("div", { style: "display:flex;gap:6px;flex-wrap:wrap" },
            el("button", { className: "btn sm", id: "ai-" + ix, onclick: () => runAI(q, ix) }, q.ai ? "Re-run AI" : "Run AI"),
            el("button", { className: "btn sm danger", onclick: () => { const ix2 = queue.indexOf(q); if (ix2 > -1) { URL.revokeObjectURL(q.url); queue.splice(ix2, 1); } renderQueue(); } }, "Remove"),
          ),
          q.ai ? el("em", { className: "ai-status" }, "AI suggests: " + (q.ai.category || "—") + (q.ai.tags?.length ? " · " + q.ai.tags.slice(0, 4).join(", ") : "") + (q.ai.needs_review ? "  (needs review)" : "")) : null,
        ),
      ));
    });
  }

  async function runAI(q, ix) {
    if (RL.mode !== "cloud") {
      q.ai = { category: q.category, needs_review: true };
      toast("AI needs cloud mode (Supabase + AI_API_KEY secret). Set the subcategory manually for now.");
      renderQueue();
      return;
    }
    const btn = $("#ai-" + ix);
    if (btn) { btn.disabled = true; btn.textContent = "Running…"; }
    try {
      const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(q.file); });
      const r = await RL.aiCategorize(dataUrl, q.file.type, q.file.type.startsWith("video") ? "video" : "image");
      q.ai = r.ok ? r : { category: q.category, needs_review: true, note: r.error || "AI unavailable" };
      if (q.ai.category && !q.category) q.category = q.ai.category;
    } catch (e) {
      q.ai = { category: q.category, needs_review: true, note: String(e.message || e) };
    }
    if (btn) btn.disabled = false;
    renderQueue();
  }

  $("#upSave").onclick = async () => {
    if (!queue.length) return toast("Add at least one file first.");
    let saved = 0, failed = 0;
    for (let ix = queue.length - 1; ix >= 0; ix--) {
      const q = queue[ix];
      const cat = q.category;
      if (!cat) return toast("Pick a category for every item before saving.");
      try {
        const { path, posterPath } = await RL.uploadFile(q.file, {});
        await RL.addReference({
          user_id: RL.Auth.user?.id ?? "anon",
          title: q.title || q.file.name,
          description: null,
          type: q.file.type.startsWith("video") ? "video" : "image",
          media_path: path,
          poster_path: posterPath,
          category_id: cat,
          subcategory_id: null,
          tags: q.ai?.tags || [],
          visual_style: q.ai?.visual_style,
          dominant_colors: q.ai?.dominant_colors,
          use_cases: q.ai?.use_cases,
          ai_analysis: q.ai || null,
          ai_needs_review: !!q.ai?.needs_review,
          is_favourite: false,
          is_archived: false,
        });
        saved++;
      } catch (e) {
        failed++;
        toast("Failed to save " + q.file.name + ": " + e.message);
      }
    }
    if (saved && !failed) {
      const lastCat = queue[0]?.category || $("#upCat").value;
      queue.length = 0;
      $("#up").close();
      toast(saved + " reference(s) saved");
      // land on the category we just saved into, if we can tell
      setView(lastCat ? "cat:" + lastCat : state.view.startsWith("cat:") ? state.view : "all");
      return;
    }
    if (saved) toast(saved + " saved, " + failed + " failed — retry the failed ones from this dialog");
    else toast("Nothing saved. Fix the category and try again.");
  };

  // ============================================================
  // TOP CONTROLS
  // ============================================================
  function initControls() {
    $$(".seg").forEach((seg) => {
      const k = seg.dataset.k;
      $$(".seg-btn", seg).forEach((b) => {
        b.onclick = () => {
          state[k] = b.dataset.v;
          $$(".seg-btn", seg).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
          state.activeRefs = applyFilters(state.activeRefs.filter(() => true));
          renderMain();
        };
      });
    });
    $("#q").oninput = (e) => { state.q = e.target.value; state.activeRefs = applyFilters(state.activeRefs); renderMain(); };
    $("#sort").onchange = (e) => { state.sort = e.target.value; state.activeRefs = applyFilters(state.activeRefs); renderMain(); };
    $("#menu").onclick = () => document.body.classList.toggle("drawer");
    $("#scrim").onclick = () => document.body.classList.remove("drawer");
  }

  // ============================================================
  // LOGIN + BOOT
  // ============================================================
  function bindLogin() {
    $("#lSign").onclick = async () => {
      const email = $("#lEmail").value, pass = $("#lPass").value;
      if (!email || !pass) return toast("Enter an email and password.");
      try {
        await RL.Auth.signUp(email, pass);
        toast("Account created. Check your inbox to confirm, then sign in.");
        $("#login").hidden = true;
        start();
      } catch (e) { toast("Sign-up failed: " + e.message); }
    };
  }

  async function boot() {
    if (RL.mode === "cloud" && !RL.Auth.user) {
      $("#login").hidden = false;
      bindLogin();
      $("#loginForm").onsubmit = async (e) => {
        e.preventDefault();
        try {
          await RL.Auth.signIn($("#lEmail").value, $("#lPass").value);
          $("#login").hidden = true;
          start();
        } catch (err) { toast("Sign in failed: " + err.message); }
      };
      RL.Auth.onAuth?.((s) => {
        if (s?.user) { $("#login").hidden = true; start(); }
        else if (s?.event === "SIGNED_OUT") location.reload();
      });
      return;
    }
    start();
  }

  async function start() {
    initControls();
    initDnd();
    await load();
  }

  boot();
})();
