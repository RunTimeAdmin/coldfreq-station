const DAY = 86400_000;
const RETRY = 60_000;

// Wraps ask() so it runs once each UTC day, and again a minute after it answers false. now() is the station's time in
// milliseconds. The wait uses our own clock, since the station sets the other one.
// For update() in app.js to call between its last request and saving. Never call it from anywhere else: the station
// could time these requests like any other.
export function daily(now, ask) {
  let day = 0;
  let asked = -RETRY;
  return async () => {
    const today = Math.floor((now() - 5000) / DAY); // a little late, so a clock that's slightly off doesn't get yesterday's
    if (today <= day || performance.now() - asked < RETRY) return;
    asked = performance.now();
    if (await ask()) day = today;
  };
}
