export function idleTimer(stop, { schedule = setTimeout, clear = clearTimeout, delay = 7200000 } = {}) {
  let timer, count = 0, generation = 0;
  function arm() {
    const current = ++generation;
    timer = schedule(() => {
      if (!count && current === generation) stop();
    }, delay);
  }
  arm();
  return function begin() {
    clear(timer);
    generation++;
    count++;
    let completed = false;
    return function finish(lastClosed = false) {
      if (completed) return;
      completed = true;
      if (--count) return;
      if (lastClosed) stop();
      else arm();
    };
  };
}
