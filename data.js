// ============================================================
// Data layer: one API over either Supabase (cloud) or browser (local).
// Every screen in app.js calls these functions and never touches
// the backend directly, so the two modes are swappable.
//
// Local mode loads window.SEED (js/data-seed.js) and persists to
// localStorage/IndexedDB. It is for testing the UI and for running
// your existing library without a Supabase project.
// ============================================================

(function () {
  const cfg = window.APP_CONFIG;
  const isCloud = (cfg.mode === "cloud") || (cfg.mode === "auto" && cfg.supabaseUrl && cfg.supabaseAnonKey);
  let client = null;
  if (isCloud) {
    // @ts-ignore
    const { createClient } = window.supabase || {};
    if (!window.supabase) throw new Error("Supabase JS library not loaded. Add the CDN script in index.html.");
    client = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  }

  // ---------- local-mode persistence ----------
  const LS = {
    favs: "rl-favs", notes: "rl-notes",
    items: "rl-items", cats: "rl-cats", tools: "rl-tools",
    colls: "rl-colls", collItems: "rl-coll-items",
    archived: "rl-archived", bin: "rl-bin", replaced: "rl-replaced",
    viewHist: "rl-viewhist",
  };
  const readLS = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  function localItems() { return readLS(LS.items, window.SEED?.items ?? []); }
  function setLocalItems(v) { writeLS(LS.items, v); }
  function localCats() { return readLS(LS.cats, window.SEED?.categories ?? []); }
  function setLocalCats(v) { writeLS(LS.cats, v); }

  // Cloud rows use category_id / subcategory_id / relative storage paths;
  // local items use category / subcategory / "media/..." paths. The app
  // works in one shape: category/subcategory slugs + absolute media/poster URLs.
  function normalize(ref) {
    if (ref.category === undefined && ref.category_id !== undefined) {
      ref.category = ref.category_id;
      ref.subcategory = ref.subcategory_id ?? ref.subcategory;
    }
    if (isCloud && ref.media_path && !/^https?:/.test(ref.media_path) && client) {
      ref._media_storage = ref.media_path; // raw storage path, kept for delete/replace
      ref.media_path = client.storage.from("media").getPublicUrl(ref.media_path).data.publicUrl;
    }
    if (isCloud && ref.poster_path && !/^https?:/.test(ref.poster_path) && client) {
      ref._poster_storage = ref.poster_path;
      ref.poster_path = client.storage.from("thumbs").getPublicUrl(ref.poster_path).data.publicUrl;
    }
    return ref;
  }
  // Cloud category rows carry parent_id; the app works with parent.
  function normalizeCat(c) {
    c.parent = c.parent ?? c.parent_id;
    if (!c.slug && c.id) c.slug = c.id;
    return c;
  }

  // ---------- auth (cloud) ----------
  const Auth = {
    user: null,
    async signIn(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error; Auth.user = data.user;
    },
    async signUp(email, password) {
      const { data, error } = await client.auth.signUp({ email, password });
      if (error) throw error; return data.user;
    },
    async signOut() { await client.auth.signOut(); Auth.user = null; },
    async me() { const { data } = await client.auth.getUser(); Auth.user = data.user; return data.user; },
    onAuth(cb) { return client.auth.onAuthStateChange((_e, s) => { Auth.user = s?.user ?? null; cb?.(s); }); },
  };

  // ---------- storage helpers (cloud) ----------
  // Namespaced by the signed-in user so the `media_rw` RLS policy
  // (first path segment === auth.uid()) is satisfied. Local mode ignores it.
  const upath = (p) => (isCloud ? `${Auth.user?.id ?? "anon"}/${p}` : p);

  async function uploadMedia(bucket, path, file, mime) {
    const { error } = await client.storage.from(bucket).upload(path, file, { contentType: mime, upsert: true });
    if (error) throw error;
  }
  async function makePublic(bucket, path) {
    const { data } = client.storage.from(bucket).getPublicUrl(path);
    return data.publicUrl;
  }
  async function deleteMedia(bucket, path) {
    if (path) await client.storage.from(bucket).remove([path]);
  }

  // ============================================================
  // Public API
  // ============================================================
  const API = {
    mode: isCloud ? "cloud" : "local",
    Auth,

    // ---- categories ----
    async getCategories() {
      if (isCloud) {
        const { data, error } = await client.from("categories").select("*").order("sort_order");
        if (error) throw error; return (data || []).map(normalizeCat);
      }
      return localCats();
    },
    async createCategory(c) {
      if (isCloud) { const { data, error } = await client.from("categories").insert(c).select().single(); if (error) throw error; return data; }
      const all = localCats(); all.push({ slug: c.slug, ...c, id: c.slug }); setLocalCats(all); return c;
    },
    async updateCategory(slug, patch) {
      if (isCloud) { const { error } = await client.from("categories").update(patch).eq("slug", slug); if (error) throw error; return; }
      const all = localCats(); setLocalCats(all.map(x => x.slug === slug ? { ...x, ...patch } : x));
    },
    async deleteCategory(slug, moveItemsTo) {
      // Never delete references: move them.
      if (isCloud) {
        if (moveItemsTo) {
          const { data: refs } = await client.from("references").select("id").eq("category_id", slug).or(`subcategory_id.eq.${slug},subcategory_id.is.null`);
          await client.from("references").update({ category_id: moveItemsTo, subcategory_id: moveItemsTo }).eq("id", refs.map(r => r.id));
        }
        const { error } = await client.from("categories").delete().eq("slug", slug);
        if (error) throw error; return;
      }
      const items = localItems();
      items.forEach(i => { if (i.category === slug) { i.category = moveItemsTo || i.category; } });
      setLocalItems(items);
      setLocalCats(localCats().filter(c => c.slug !== slug));
    },

    // ---- references ----
    async listReferences(filter = {}) {
      let q;
      if (isCloud) {
        q = client.from("references").select("*");
        q = q.eq("is_archived", !!filter.archived ? true : false).is("deleted_at", null).eq("user_id", Auth.user?.id ?? "anon");
        if (filter.category) q = q.eq("category_id", filter.category);
        if (filter.subcategory) q = q.eq("subcategory_id", filter.subcategory);
        if (filter.type) q = q.eq("type", filter.type);
        if (filter.collection) {
          const { data: ci } = await client.from("collection_items").select("reference_id").eq("collection_id", filter.collection);
          const ids = ci.map(r => r.reference_id);
          q = q.in("id", ids.length ? ids : ["none"]);
        }
        if (filter.q) q = q.or(`title.ilike.%${filter.q}%,description.ilike.%${filter.q}%`);
        if (filter.favOnly) q = q.eq("is_favourite", true);
        const { data, error } = await q;
        if (error) throw error; return (data || []).map(normalize);
      }
      // local
      const notes = readLS(LS.notes, {}), favs = readLS(LS.favs, []);
      let list = localItems().filter(i => !i.is_archived && !i._deleted)
        .map(i => ({ ...i, is_favourite: favs.includes(i.id), description: i.description ?? notes[i.id] ?? null }));
      if (filter.category) list = list.filter(i => i.category === filter.category);
      if (filter.subcategory) list = list.filter(i => i.subcategory === filter.subcategory);
      if (filter.type) list = list.filter(i => i.type === filter.type);
      if (filter.favOnly) list = list.filter(i => i.is_favourite);
      if (filter.q) { const s = filter.q.toLowerCase(); list = list.filter(i => (i.title + " " + (i.tags?.join(" ") || "") + " " + (i.description || "")).toLowerCase().includes(s)); }
      return list;
    },
    async getReference(id) {
      if (isCloud) { const { data, error } = await client.from("references").select("*").eq("id", id).single(); if (error) throw error; return normalize(data); }
      return localItems().find(i => i.id === id);
    },

    async addReference(rec) {
      if (isCloud) {
        const { data, error } = await client.from("references").insert(rec).select().single();
        if (error) throw error; return data;
      }
      const all = localItems(); rec.id = rec.id || ("u-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7));
      all.push(rec); setLocalItems(all); return rec;
    },
    async updateReference(id, patch) {
      if (isCloud) { const { error } = await client.from("references").update(patch).eq("id", id); if (error) throw error; return; }
      setLocalItems(localItems().map(i => i.id === id ? { ...i, ...patch } : i));
    },
    async archiveReferences(ids, val) {
      if (isCloud) { await client.from("references").update({ is_archived: val }).in("id", ids); return; }
      setLocalItems(localItems().map(i => ids.includes(i.id) ? { ...i, is_archived: val } : i));
    },
    async moveReferences(ids, category, subcategory) {
      if (isCloud) { await client.from("references").update({ category_id: category, subcategory_id: subcategory || null }).in("id", ids); return; }
      setLocalItems(localItems().map(i => ids.includes(i.id) ? { ...i, category, subcategory: subcategory || i.subcategory } : i));
    },
    // recycle bin: soft delete + permanent
    async binReferences(ids) {
      if (isCloud) { await client.from("references").update({ deleted_at: new Date().toISOString() }).in("id", ids); return; }
      setLocalItems(localItems().map(i => ids.includes(i.id) ? { ...i, _deleted: true } : i));
    },
    async restoreReferences(ids) {
      if (isCloud) { await client.from("references").update({ deleted_at: null }).in("id", ids); return; }
      setLocalItems(localItems().map(i => ids.includes(i.id) ? { ...i, _deleted: false, _archivedFromBin: false } : i));
    },
    async permanentDelete(ids) {
      if (isCloud) {
        // fetch media first, delete from storage, then hard delete row
        const { data } = await client.from("references").select("media_path,poster_path,category_id").in("id", ids);
        for (const r of data) {
          await deleteMedia("media", r.media_path);
          // posters are stored in the thumbs bucket under a posters/ prefix
          if (r.poster_path) await deleteMedia("thumbs", r.poster_path);
        }
        await client.from("references").delete().in("id", ids);
        return;
      }
      setLocalItems(localItems().filter(i => !ids.includes(i.id)));
    },
    async binList() {
      if (isCloud) { const { data } = await client.from("references").select("*").eq("user_id", Auth.user?.id ?? "anon").not("deleted_at", "is", null); return (data || []).map(normalize); }
      const favs = readLS(LS.favs, []); return localItems().filter(i => i._deleted).map(i => ({ ...i, is_favourite: favs.includes(i.id) }));
    },
    async archivedList() {
      if (isCloud) { const { data } = await client.from("references").select("*").eq("user_id", Auth.user?.id ?? "anon").eq("is_archived", true).is("deleted_at", null); return (data || []).map(normalize); }
      const notes = readLS(LS.notes, {}), favs = readLS(LS.favs, []);
      return localItems().filter(i => i.is_archived && !i._deleted).map(i => ({ ...i, is_favourite: favs.includes(i.id), description: i.description ?? notes[i.id] ?? null }));
    },

    // ---- favourites ----
    async toggleFav(id, val) {
      if (isCloud) { await client.from("references").update({ is_favourite: val }).eq("id", id); return; }
      const f = readLS(LS.favs, []); const i = f.indexOf(id);
      if (val && i === -1) f.push(id); if (!val && i !== -1) f.splice(i, 1);
      writeLS(LS.favs, f);
    },
    async favList() {
      if (isCloud) { const { data } = await client.from("references").select("*").eq("user_id", Auth.user?.id ?? "anon").eq("is_favourite", true).is("deleted_at", null); return (data || []).map(normalize); }
      const notes = readLS(LS.notes, {}), f = readLS(LS.favs, []);
      return localItems().filter(i => f.includes(i.id) && !i._deleted).map(i => ({ ...i, is_favourite: true, description: i.description ?? notes[i.id] ?? null }));
    },

    // ---- notes ----
    async setNote(id, text) {
      if (isCloud) { await client.from("references").update({ description: text }).eq("id", id); return; }
      const n = readLS(LS.notes, {}); text ? (n[id] = text) : delete n[id]; writeLS(LS.notes, n);
    },

    // ---- collections ----
    async listCollections() {
      if (isCloud) { const { data } = await client.from("collections").select("*").eq("user_id", Auth.user?.id ?? "anon").order("sort_order"); return data; }
      return readLS(LS.colls, []);
    },
    async createCollection({ name, description }) {
      if (isCloud) { const { data, error } = await client.from("collections").insert({ name, description, user_id: Auth.user?.id ?? "anon" }).select().single(); if (error) throw error; return data; }
      const c = { id: "loc-" + Date.now(), name, description, user_id: "local" };
      writeLS(LS.colls, readLS(LS.colls, []).concat(c)); return c;
    },
    async updateCollection(id, patch) {
      if (isCloud) { await client.from("collections").update(patch).eq("id", id); return; }
      writeLS(LS.colls, readLS(LS.colls, []).map(c => c.id === id ? { ...c, ...patch } : c));
    },
    async deleteCollection(id) {
      if (isCloud) { await client.from("collections").delete().eq("id", id); return; }
      writeLS(LS.colls, readLS(LS.colls, []).filter(c => c.id !== id));
      writeLS(LS.collItems, readLS(LS.collItems, []).filter(x => x.collection_id !== id));
    },
    async addToCollection(collId, refId) {
      if (isCloud) { await client.from("collection_items").upsert({ collection_id: collId, reference_id: refId }); return; }
      const ci = readLS(LS.collItems, []);
      if (!ci.some(x => x.collection_id === collId && x.reference_id === refId)) ci.push({ collection_id: collId, reference_id: refId });
      writeLS(LS.collItems, ci);
    },
    async removeFromCollection(collId, refId) {
      if (isCloud) { await client.from("collection_items").delete().eq("collection_id", collId).eq("reference_id", refId); return; }
      writeLS(LS.collItems, readLS(LS.collItems, []).filter(x => !(x.collection_id === collId && x.reference_id === refId)));
    },
    async collectionItems(collId) {
      if (isCloud) { const { data } = await client.from("collection_items").select("reference_id").eq("collection_id", collId); return data.map(x => x.reference_id); }
      return readLS(LS.collItems, []).filter(x => x.collection_id === collId).map(x => x.reference_id);
    },

    // ---- tools ----
    async listTools() {
      if (isCloud) { const { data } = await client.from("tools").select("*").eq("user_id", Auth.user?.id ?? "anon").order("sort_order"); return data; }
      return readLS(LS.tools, null) ?? window.SEED?.tools ?? [
        { name: "Awwwards", url: "https://www.awwwards.com/", sort_order: 0 },
        { name: "Behance", url: "https://www.behance.net/", sort_order: 1 },
        { name: "Dribbble", url: "https://dribbble.com/", sort_order: 2 },
        { name: "Pinterest", url: "https://www.pinterest.com/", sort_order: 3 },
        { name: "Godly", url: "https://godly.site/", sort_order: 4 },
        { name: "Mobbin", url: "https://mobbin.com/", sort_order: 5 },
      ];
    },
    async addTool(t) {
      if (isCloud) { const { data } = await client.from("tools").insert({ ...t, user_id: Auth.user?.id ?? "anon" }).select().single(); return data; }
      writeLS(LS.tools, readLS(LS.tools, []).concat(t)); return t;
    },
    async updateTool(id, patch) {
      if (isCloud) { await client.from("tools").update(patch).eq("id", id); return; }
      writeLS(LS.tools, readLS(LS.tools, []).map(t => t.id === id ? { ...t, ...patch } : t));
    },
    async deleteTool(id) {
      if (isCloud) { await client.from("tools").delete().eq("id", id); return; }
      writeLS(LS.tools, readLS(LS.tools, []).filter(t => t.id !== id));
    },

    // ---- uploads ----
    async uploadFile(file, opts = {}) {
      // returns { id, path, posterPath } ; caller inserts the reference row
      const safe = file.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
      const stamp = Date.now();
      if (isCloud) {
        const bucket = "media";
        const path = upath(`${opts.subdir || "uploads"}/${stamp}-${safe}`);
        await uploadMedia(bucket, path, file, file.type);
        let posterPath = null;
        if (opts.poster) {
          const ppath = upath(`posters/${stamp}-${safe}.jpg`);
          await uploadMedia("thumbs", ppath, opts.poster, opts.poster.type);
          posterPath = ppath;
        }
        return { path, posterPath };
      }
      // local: just record the object URL (does not persist across reloads — by design for local mode)
      return { path: URL.createObjectURL(file), posterPath: opts.poster ? URL.createObjectURL(opts.poster) : null, local: true };
    },

    // ---- replace media (preserves ref id + metadata) ----
    async replaceMedia(ref, newFile, opts = {}) {
      if (isCloud) {
        const safeNew = newFile.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
        const oldMedia = ref._media_storage ?? ref.media_path;  // raw storage path, not the display URL
        const dir = oldMedia.replace(/[^/]+$/, "");
        const newMedia = upath(`${dir}replaced-${Date.now()}-${safeNew}`);
        await uploadMedia("media", newMedia, newFile, newFile.type);
        const oldPoster = ref._poster_storage ?? null;
        // record history BEFORE deleting old, so a failed delete still restores the previous file
        const hist = {
          reference_id: ref.id,
          old_media_path: oldMedia,
          old_poster_path: oldPoster,
          old_description: JSON.stringify({ media: oldMedia, poster: oldPoster, w: ref.width, h: ref.height }),
          replaced_at: new Date().toISOString(),
        };
        await client.from("replacement_history").insert(hist);
        // update the same row in place: id, title, category, tags all preserved
        await client.from("references").update({ media_path: newMedia, poster_path: null, width: opts.width ?? ref.width, height: opts.height ?? ref.height, updated_at: new Date().toISOString() }).eq("id", ref.id);
        await deleteMedia("media", oldMedia);
        if (oldPoster) await deleteMedia("thumbs", oldPoster);
        return { path: newMedia, hist };
      }
      writeLS(LS.replaced, readLS(LS.replaced, []).concat({ reference_id: ref.id, old_media_path: ref.media_path, new_file: newFile.name, at: new Date().toISOString() }));
      return { path: URL.createObjectURL(newFile), hist: {} };
    },

    // ---- view history (recently viewed) ----
    async recordView(refId) {
      if (isCloud) { await client.from("view_history").upsert({ user_id: Auth.user?.id ?? "anon", reference_id: refId }, { onConflict: "user_id,reference_id" }); return; }
      const v = readLS(LS.viewHist, {}); v[refId] = Date.now(); writeLS(LS.viewHist, v);
    },
    async recentlyViewed(n = 20) {
      if (isCloud) {
        const { data } = await client.from("view_history").select("reference_id, viewed_at").eq("user_id", Auth.user?.id ?? "anon").order("viewed_at", { ascending: false }).limit(n);
        return data.map(x => x.reference_id);
      }
      const v = readLS(LS.viewHist, {});
      return Object.entries(v).sort((a, b) => b[1] - a[1]).slice(0, n).map(([id]) => id);
    },

    // ---- AI categorization (delegates to edge function) ----
    async aiCategorize(dataUrl, mime, type) {
      const resp = await fetch(cfg.supabaseUrl + "/functions/v1/ai-categorize", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: cfg.supabaseAnonKey, Authorization: `Bearer ${cfg.supabaseAnonKey}` },
        body: JSON.stringify({ dataUrl, mime, type }),
      });
      return await resp.json();
    },

    // ---- storage monitoring (real numbers, not fake) ----
    async storageStats() {
      if (isCloud) {
        const { data } = await client.from("references").select("id, type").eq("user_id", Auth.user?.id ?? "anon").is("deleted_at", null);
        const imgs = data.filter(r => r.type === "image").length;
        const vids = data.length - imgs;
        return { total: data.length, images: imgs, videos: vids, source: "supabase" };
      }
      const all = localItems();
      return { total: all.length, images: all.filter(i => i.type === "image").length, videos: all.filter(i => i.type === "video").length, source: "local" };
    },
  };

  window.RL = API;
})();
