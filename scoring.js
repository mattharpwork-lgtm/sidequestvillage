
// Side Quest Village - shared scoring logic.
// Shared by the admin, profile, and leaderboard pages; operates on data loaded from the shared database.
(function () {
  const STORE_KEY = "sideQuestVillage.v2";

  function load() {
    const d = JSON.parse(localStorage.getItem(STORE_KEY) || "null") || {};
    return {
      events: d.events || [],
      activities: d.activities || [],
      achievements: d.achievements || [],
      playerAchievements: d.playerAchievements || [],
      checkins: d.checkins || []
    };
  }

  const norm = s => String(s || "").trim().toLowerCase();

  function eventDate(data, checkin) {
    const ev = data.events.find(e => e.id === checkin.eventId);
    return ev && ev.date ? ev.date : checkin.createdAt.slice(0, 10);
  }

  // Time (ISO string) when a goal was first satisfied, or null.
  function goalSatisfiedAt(data, checkins, goal) {
    const matching = checkins
      .filter(c => {
        const act = data.activities.find(a => a.id === c.activityId);
        if (goal.activity && (!act || act.name !== goal.activity)) return false;
        if (goal.scope === "series") {
          const ev = data.events.find(e => e.id === c.eventId);
          return ev && ev.series === goal.scopeValue;
        }
        if (goal.scope === "event") return c.eventId === goal.scopeValue;
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const seenEvents = new Set();
    let count = 0;
    for (const c of matching) {
      if (goal.distinct) {
        if (seenEvents.has(c.eventId)) continue;
        seenEvents.add(c.eventId);
      }
      count++;
      if (count >= goal.count) return c.createdAt;
    }
    return null;
  }

  function evaluateAchievement(data, checkins, ach) {
    if (ach.archived || !Array.isArray(ach.goals) || ach.goals.length === 0) return { earned: false };
    const inWindow = checkins.filter(c => {
      const d = eventDate(data, c);
      return (!ach.startDate || d >= ach.startDate) && (!ach.endDate || d <= ach.endDate);
    });
    let latest = null;
    for (const goal of ach.goals) {
      const at = goalSatisfiedAt(data, inWindow, goal);
      if (!at) return { earned: false };
      if (!latest || at > latest) latest = at;
    }
    return { earned: true, earnedAt: latest };
  }

  function people(data) {
    const map = new Map();
    data.checkins.forEach(c => {
      const key = norm(c.name);
      if (!map.has(key)) map.set(key, { name: c.name.trim(), checkins: [] });
      map.get(key).checkins.push(c);
    });
    (data.playerAchievements || []).forEach(record => {
      const key = norm(record.playerName);
      if (!key) return;
      if (!map.has(key)) map.set(key, { name: record.playerName.trim(), checkins: [] });
    });
    return [...map.values()];
  }

  function summarize(data, person) {
    const checkins = person.checkins || [];
    const pointsFromActivities = checkins.reduce((sum, c) => {
      const act = data.activities.find(a => a.id === c.activityId);
      return sum + (act ? act.points : 0);
    }, 0);
    const earnedById = new Map();
    data.achievements.forEach(ach => {
      const result = evaluateAchievement(data, checkins, ach);
      if (result.earned) earnedById.set(ach.id, { ach, result, manual: false });
    });
    (data.playerAchievements || [])
      .filter(record => norm(record.playerName) === norm(person.name))
      .forEach(record => {
        const ach = data.achievements.find(item => item.id === record.achievementId);
        if (!ach || ach.archived) return;
        if (record.earned) {
          if (earnedById.has(ach.id)) earnedById.get(ach.id).manual = true;
          else earnedById.set(ach.id, {
            ach,
            result: { earned: true, earnedAt: record.updatedAt || "1970-01-01T00:00:00.000Z" },
            manual: true
          });
        } else {
          earnedById.delete(ach.id);
        }
      });
    const earned = [...earnedById.values()]
      .sort((a, b) => b.result.earnedAt.localeCompare(a.result.earnedAt));
    const bonus = earned.reduce((s, x) => s + (x.ach.bonus || 0), 0);
    return {
      points: pointsFromActivities + bonus,
      pointsFromActivities,
      bonus,
      earned,
      eventCount: new Set(checkins.map(c => c.eventId)).size
    };
  }

  window.SQV = { load, norm, people, summarize, evaluateAchievement };
})();
