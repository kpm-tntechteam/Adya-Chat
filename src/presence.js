const cycle = 180000;
const pauses = [14000, 22000, 30000];

export function presenceWindow(now = Date.now()) {
  const round = Math.floor(now / cycle);
  const resumeAt = (round + 1) * cycle;
  const lastSeenAt = resumeAt - pauses[round % pauses.length];
  return now >= lastSeenAt ? { mode: 'away', resumeAt, lastSeenAt } : null;
}
