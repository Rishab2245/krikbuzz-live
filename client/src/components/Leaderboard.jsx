export default function Leaderboard({ rows, user }) {
  return (
    <div className="panel">
      <h2 className="panel-title">Leaderboard</h2>
      {rows.length === 0 ? (
        <p className="empty">No scores yet. Predict the next over to get on the board.</p>
      ) : (
        <div className="table-wrap">
          <table className="leaderboard">
            <caption className="sr-only">Prediction leaderboard</caption>
            <thead>
              <tr><th scope="col">#</th><th scope="col">Fan</th><th scope="col">Pts</th><th scope="col">Exact</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.userId} className={user && r.userId === user.id ? 'me' : undefined}>
                  <td className="num">{r.rank}</td>
                  <th scope="row">{r.name}{user && r.userId === user.id ? <span className="you"> (you)</span> : null}</th>
                  <td className="num strong">{r.points}</td>
                  <td className="num">{r.exact}/{r.predictions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
