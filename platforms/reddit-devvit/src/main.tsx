import { Devvit, useWebView } from '@devvit/public-api';

Devvit.configure({
  redditAPI: true,
  redis: true,
});

const LB_KEY = 'hand_pong:leaderboard:v1';

Devvit.addMenuItem({
  label: 'Post Hand Pong',
  location: 'subreddit',
  onPress: async (_event, context) => {
    const subreddit = await context.reddit.getCurrentSubreddit();
    await context.reddit.submitPost({
      title: 'Hand Pong — Camera-Tracked 3D Ping Pong',
      subredditName: subreddit.name,
      preview: (
        <vstack height="100%" width="100%" alignment="center middle">
          <text size="large" weight="bold">Loading Hand Pong...</text>
        </vstack>
      ),
    });
    context.ui.showToast('Hand Pong posted!');
  },
});

Devvit.addCustomPostType({
  name: 'Hand Pong',
  height: 'tall',
  render: (context) => {
    const webView = useWebView({
      url: 'index.html',
      onMessage: async (message, hook) => {
        if (!message || typeof message !== 'object') return;
        const msg = message as { type?: string; payload?: Record<string, unknown> };

        if (msg.type === 'GET_LEADERBOARD') {
          const raw = await context.redis.get(LB_KEY);
          const entries = raw ? JSON.parse(raw) : [];
          hook.postMessage({ type: 'LEADERBOARD_DATA', entries });
        }

        if (msg.type === 'SUBMIT_SCORE' && msg.payload) {
          const user = await context.reddit.getCurrentUser();
          const username = user ? `u/${user.username}` : 'Redditor';
          const raw = await context.redis.get(LB_KEY);
          let entries: Array<Record<string, unknown>> = raw ? JSON.parse(raw) : [];

          const bestRally = Number(msg.payload.bestRally || 0);
          const wins = Number(msg.payload.wins || 0);
          const losses = Number(msg.payload.losses || 0);
          const id = user ? `reddit_${user.id}` : 'reddit_anon';

          const idx = entries.findIndex((e) => e.id === id);
          if (idx >= 0) {
            entries[idx] = {
              id,
              name: username,
              platform: 'reddit',
              bestRally: Math.max(Number(entries[idx].bestRally || 0), bestRally),
              wins: Math.max(Number(entries[idx].wins || 0), wins),
              losses: Math.max(Number(entries[idx].losses || 0), losses),
            };
          } else {
            entries.push({ id, name: username, platform: 'reddit', bestRally, wins, losses });
          }

          entries.sort((a, b) => Number(b.bestRally) - Number(a.bestRally));
          entries = entries.slice(0, 10);
          await context.redis.set(LB_KEY, JSON.stringify(entries));
          hook.postMessage({ type: 'LEADERBOARD_DATA', entries });
        }
      },
    });

    return (
      <vstack height="100%" width="100%" alignment="center middle" gap="medium">
        <text size="xlarge" weight="bold">Hand Pong</text>
        <button appearance="primary" onPress={() => webView.mount()}>
          Play Hand Pong
        </button>
      </vstack>
    );
  },
});

export default Devvit;
