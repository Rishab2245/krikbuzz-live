import * as webpush from 'web-push';

/**
 * Bonus: Web Push for wickets. VAPID keys come from env, or are generated once and kept
 * in the settings table so subscriptions survive restarts.
 */
export async function createPush({ cfg, db, log = console }) {
  let publicKey = cfg.vapidPublicKey;
  let privateKey = cfg.vapidPrivateKey;
  if (!publicKey || !privateKey) {
    const { rows } = await db.query("SELECT value FROM settings WHERE key = 'vapid'");
    if (rows[0]) {
      ({ publicKey, privateKey } = rows[0].value);
    } else {
      ({ publicKey, privateKey } = webpush.generateVAPIDKeys());
      await db.query(
        "INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING",
        [JSON.stringify({ publicKey, privateKey })],
      );
    }
  }
  webpush.setVapidDetails(cfg.vapidSubject, publicKey, privateKey);

  async function subscribe({ matchId, userId, subscription }) {
    await db.query(
      `INSERT INTO push_subscriptions (endpoint, match_id, user_id, data) VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET match_id = EXCLUDED.match_id, data = EXCLUDED.data`,
      [subscription.endpoint, matchId, userId ?? null, JSON.stringify(subscription)],
    );
  }

  async function unsubscribe(endpoint) {
    await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
  }

  async function notifyWicket(ball) {
    const { rows } = await db.query('SELECT endpoint, data FROM push_subscriptions WHERE match_id = $1', [ball.matchId]);
    if (!rows.length) return 0;
    const payload = JSON.stringify({
      title: `WICKET! ${ball.wicket.playerOut}`,
      body: `${ball.battingTeam} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs}) - ${ball.wicket.how}, ${ball.bowler}`,
      tag: `wicket-${ball.matchId}`,
      url: `/?match=${ball.matchId}`,
    });
    let sent = 0;
    await Promise.all(rows.map(async (r) => {
      try {
        await webpush.sendNotification(r.data, payload, { TTL: 60, urgency: 'high' });
        sent += 1;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) await unsubscribe(r.endpoint);
        else log.debug?.('push failed', err.statusCode || err.message);
      }
    }));
    return sent;
  }

  return { publicKey, subscribe, unsubscribe, notifyWicket };
}
