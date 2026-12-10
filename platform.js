// Cross-platform persistence & integration bridge for:
// 1. Telegram Mini Apps (Telegram.WebApp.CloudStorage + HapticFeedback)
// 2. Reddit Devvit Web (postMessage bridge to Devvit Redis backend)
// 3. Standalone browser (localStorage fallback)

const LOCAL_LB_KEY = "hand_pong_leaderboard_v1";

export function detectPlatform() {
  if (window.Telegram?.WebApp?.initData) return "telegram";
  if (window.parent !== window && document.referrer.includes("reddit")) return "reddit";
  return "web";
}

export class PlatformBridge {
  constructor() {
    this.platform = detectPlatform();
    this.user = this.resolveUser();
    this.redditPending = new Map();

    if (window.Telegram?.WebApp) {
      window.Telegram.WebApp.ready();
      window.Telegram.WebApp.expand();
    }

    if (this.platform === "reddit") {
      window.addEventListener("message", (event) => {
        const msg = event.data?.type === "devvit-message" ? event.data.data?.message : event.data;
        if (!msg || !msg.type) return;
        if (msg.type === "LEADERBOARD_DATA" && this.redditPending.has("lb")) {
          this.redditPending.get("lb")(msg.entries || []);
          this.redditPending.delete("lb");
        }
      });
    }
  }

  resolveUser() {
    const tgUser = window.Telegram?.WebApp?.initDataUnsafe?.user;
    if (tgUser) {
      return {
        id: `tg_${tgUser.id}`,
        name: tgUser.username ? `@${tgUser.username}` : tgUser.first_name || "Player",
      };
    }
    return { id: "local_player", name: "You" };
  }

  haptic(kind = "light") {
    try {
      window.Telegram?.WebApp?.HapticFeedback?.impactOccurred(kind);
    } catch (_) {}
  }

  async getLeaderboard() {
    // 1. Reddit Devvit Redis via postMessage
    if (this.platform === "reddit") {
      const fromHost = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 900);
        this.redditPending.set("lb", (entries) => {
          clearTimeout(timer);
          resolve(entries);
        });
        window.parent.postMessage({ type: "GET_LEADERBOARD" }, "*");
      });
      if (Array.isArray(fromHost)) return fromHost;
    }

    // 2. Telegram CloudStorage (personal best) + local fallback
    if (this.platform === "telegram" && window.Telegram?.WebApp?.CloudStorage) {
      const tgBest = await new Promise((resolve) => {
        window.Telegram.WebApp.CloudStorage.getItem("best_score", (err, val) => {
          if (!err && val) {
            try {
              resolve(JSON.parse(val));
              return;
            } catch (_) {}
          }
          resolve(null);
        });
      });
      if (tgBest) {
        return [tgBest];
      }
    }

    // 3. LocalStorage fallback
    try {
      const raw = localStorage.getItem(LOCAL_LB_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  async submitScore({ bestRally, wins, losses }) {
    const entry = {
      id: this.user.id,
      name: this.user.name,
      platform: this.platform,
      bestRally,
      wins,
      losses,
      updatedAt: Date.now(),
    };

    // Save locally
    let list = [];
    try {
      const raw = localStorage.getItem(LOCAL_LB_KEY);
      list = raw ? JSON.parse(raw) : [];
    } catch (_) {}

    const idx = list.findIndex((e) => e.id === entry.id);
    if (idx >= 0) {
      list[idx] = {
        ...entry,
        bestRally: Math.max(list[idx].bestRally || 0, bestRally),
        wins: Math.max(list[idx].wins || 0, wins),
        losses: Math.max(list[idx].losses || 0, losses),
      };
    } else {
      list.push(entry);
    }
    list.sort((a, b) => (b.bestRally - a.bestRally) || (b.wins - a.wins));
    list = list.slice(0, 10);
    try {
      localStorage.setItem(LOCAL_LB_KEY, JSON.stringify(list));
    } catch (_) {}

    // Save to Telegram CloudStorage
    if (this.platform === "telegram" && window.Telegram?.WebApp?.CloudStorage) {
      const best = list.find((e) => e.id === entry.id) || entry;
      window.Telegram.WebApp.CloudStorage.setItem("best_score", JSON.stringify(best));
    }

    // Post to Reddit Devvit host (stores in Redis)
    if (this.platform === "reddit") {
      window.parent.postMessage({ type: "SUBMIT_SCORE", payload: entry }, "*");
    }

    return list;
  }
}

export const platform = new PlatformBridge();
