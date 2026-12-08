
// Side Quest Village - shared data layer (Supabase).
// Pages keep working on a plain in-memory object called "data" with the shape
// { events, activities, achievements, playerAchievements, checkins }. This file loads that object
// from Supabase and writes back only the records that changed.
(function () {
  const cfg = window.SQV_CONFIG || {};
  const client = window.supabase && cfg.SUPABASE_URL
    ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY)
    : null;

  const TABLES = {
    events: { table: "events", dateFields: ["date"] },
    activities: { table: "activities", dateFields: [] },
    achievements: { table: "achievements", dateFields: ["startDate", "endDate"] },
    playerAchievements: { table: "player_achievements", dateFields: ["updatedAt"] },
    checkins: { table: "checkins", dateFields: [] }
  };

  // App field name -> database column name
  const COLUMNS = {
    events: { id: "id", name: "name", date: "date", series: "series", description: "description" },
    activities: { id: "id", eventId: "event_id", name: "name", points: "points" },
    achievements: { id: "id", name: "name", badge: "badge", bonus: "bonus", description: "description",
                    startDate: "start_date", endDate: "end_date", archived: "archived", goals: "goals" },
    playerAchievements: { id: "id", playerName: "player_name", achievementId: "achievement_id", earned: "earned", updatedAt: "updated_at" },
    checkins: { id: "id", name: "name", eventId: "event_id", activityId: "activity_id", createdAt: "created_at" }
  };

  let snapshot = { events: {}, activities: {}, achievements: {}, playerAchievements: {}, checkins: {} }; // id -> JSON of last synced record

  function toRow(kind, rec) {
    const row = {};
    for (const [appKey, col] of Object.entries(COLUMNS[kind])) {
      let v = rec[appKey];
      if (v === "" && TABLES[kind].dateFields.includes(appKey)) v = null;
      if (v === undefined) v = null;
      row[col] = v;
    }
    return row;
  }

  function fromRow(kind, row) {
    const rec = {};
    for (const [appKey, col] of Object.entries(COLUMNS[kind])) {
      let v = row[col];
      if (v === null || v === undefined) v = TABLES[kind].dateFields.includes(appKey) ? "" : v;
      if ((appKey === "createdAt" || appKey === "updatedAt") && v) v = new Date(v).toISOString();
      if (appKey === "goals") v = Array.isArray(v) ? v : [];
      if (appKey === "series" || appKey === "description" || appKey === "badge") v = v || "";
      rec[appKey] = v;
    }
    return rec;
  }

  async function readAllRows(table) {
    const pageSize = 1000;
    const rows = [];
    for (let from = 0; ; from += pageSize) {
      const { data: page, error } = await client.from(table).select("*").order("id", { ascending: true }).range(from, from + pageSize - 1);
      if (error) throw error;
      rows.push(...(page || []));
      if (!page || page.length < pageSize) break;
    }
    return rows;
  }

  async function loadAll() {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    const out = { events: [], activities: [], achievements: [], playerAchievements: [], checkins: [] };
    const nextSnapshot = {};
    for (const kind of Object.keys(TABLES)) {
      const rows = await readAllRows(TABLES[kind].table);
      out[kind] = rows.map(r => fromRow(kind, r));
      nextSnapshot[kind] = {};
      out[kind].forEach(rec => { nextSnapshot[kind][rec.id] = JSON.stringify(rec); });
    }
    snapshot = nextSnapshot;
    return out;
  }

  async function loadUpcomingEvents(today, limit = 3) {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    const maxResults = Math.max(1, Math.min(10, Number(limit) || 3));
    const { data: rows, error } = await client.from(TABLES.events.table)
      .select("id,name,date,series,description")
      .gte("date", today)
      .order("date", { ascending: true })
      .order("name", { ascending: true })
      .limit(maxResults);
    if (error) throw error;
    return (rows || []).map(row => fromRow("events", row));
  }

  async function loadPlayerProfiles() {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    const { data: rows, error } = await client.from("player_profiles")
      .select("player_key,player_name,avatar_config,updated_at")
      .order("player_name", { ascending: true });
    if (error) throw error;
    return rows || [];
  }

  async function loadPlayerProfileForEdit(playerKey) {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    const { data: row, error } = await client.from("player_profiles")
      .select("player_key,player_name,pin_hash,avatar_config,updated_at")
      .eq("player_key", playerKey)
      .maybeSingle();
    if (error) throw error;
    return row || null;
  }

  function playerProfileRow(profile) {
    return {
      player_key: profile.player_key,
      player_name: profile.player_name,
      pin_hash: profile.pin_hash,
      avatar_config: profile.avatar_config || {},
      updated_at: new Date().toISOString()
    };
  }

  async function createPlayerProfile(profile) {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    const { error } = await client.from("player_profiles").insert(playerProfileRow(profile));
    if (error) throw error;
  }

  async function savePlayerProfile(profile) {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    const { error } = await client.from("player_profiles").upsert(playerProfileRow(profile), { onConflict: "player_key" });
    if (error) throw error;
  }

  async function deletePlayerProfile(playerKey) {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    const { error } = await client.rpc("delete_player_profile", { p_player_key: playerKey });
    if (error) throw error;
  }

  // Writes differences between "data" and the last synced state.
  async function syncAll(data) {
    if (!client) throw new Error("Supabase is not configured. Edit config.js.");
    for (const kind of Object.keys(TABLES)) {
      const current = {};
      const upserts = [];
      (data[kind] || []).forEach(rec => {
        current[rec.id] = true;
        const json = JSON.stringify(rec);
        if (snapshot[kind][rec.id] !== json) upserts.push(toRow(kind, rec));
      });
      const deletes = Object.keys(snapshot[kind]).filter(id => !current[id]);

      if (upserts.length) {
        const { error } = await client.from(TABLES[kind].table).upsert(upserts);
        if (error) throw error;
      }
      if (deletes.length) {
        const { error } = await client.from(TABLES[kind].table).delete().in("id", deletes);
        if (error) throw error;
      }
      // Update snapshot
      snapshot[kind] = {};
      (data[kind] || []).forEach(rec => { snapshot[kind][rec.id] = JSON.stringify(rec); });
    }
  }

  window.SQV_DB = { loadAll, loadUpcomingEvents, loadPlayerProfiles, loadPlayerProfileForEdit, createPlayerProfile, savePlayerProfile, deletePlayerProfile, syncAll, isConfigured: () => !!client };
})();
