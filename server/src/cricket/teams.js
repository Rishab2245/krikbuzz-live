// Fictional sides for the always-live demo match. Batting order = array order,
// the last five players bowl.
export const DEMO_MATCH_ID = 'demo';

export const DEMO_TEAMS = [
  {
    name: 'Bengaluru Blazers',
    short: 'BLZ',
    color: '#e8590c',
    players: [
      'Aarav Mehta', 'Kabir Rao', 'Rohan Iyer', 'Vihaan Shetty', 'Ishaan Kulkarni', 'Arjun Nair',
      'Dev Malhotra', 'Siddharth Bose', 'Nikhil Pillai', 'Pranav Joshi', 'Manav Desai',
    ],
  },
  {
    name: 'Kolkata Kites',
    short: 'KIT',
    color: '#1c7ed6',
    players: [
      'Aditya Sen', 'Rahul Ghoshal', 'Sameer Banerjee', 'Kunal Dutta', 'Ayaan Chatterjee', 'Tanmay Roy',
      'Vikram Saha', 'Harsh Mitra', 'Omkar Das', 'Ritwik Pal', 'Farhan Ali',
    ],
  },
];

export function demoMatchRow(oversPerInnings) {
  return {
    id: DEMO_MATCH_ID,
    title: `${DEMO_TEAMS[0].name} vs ${DEMO_TEAMS[1].name}`,
    venue: 'Krikbuzz Demo Ground',
    teams: DEMO_TEAMS,
    overs_per_innings: oversPerInnings,
  };
}

