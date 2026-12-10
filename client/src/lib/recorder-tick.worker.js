// Ticks for the call recorder (see recorder.js). Timers in a worker keep
// running when the call's tab is in the background; the page's own timers and
// animation frames are throttled or paused there.
let timer = null
self.onmessage = (e) => {
  clearInterval(timer)
  timer = e.data > 0 ? setInterval(() => self.postMessage(0), e.data) : null
}
