"""Schedule collections from committed snapshot time, not from restore time."""

import time
from datetime import datetime, timezone
from threading import Lock


class RouteSchedule:
    def __init__(self):
        self.lock = Lock()
        self.anchor = time.time()
        self.stamp = None
        self.retry = 0.0
        self.failures = 0
        self.running = False

    def status(self, settings, stamp):
        with self.lock:
            now = time.time()
            interval = int(settings["interval_minutes"]) * 60
            if stamp != self.stamp:
                self.stamp = stamp
                self.anchor = now
                if isinstance(stamp, str):
                    try:
                        date = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
                        if date.tzinfo:
                            self.anchor = min(now, date.timestamp())
                    except (ValueError, OverflowError, OSError):
                        pass
                self.failures = 0
                self.retry = 0.0
            # A corrected wall clock must not postpone the next run indefinitely.
            self.anchor = min(self.anchor, now)
            if self.running:
                return {"schedule_state": "running", "next_run_at": None}
            target = self.anchor + interval
            retry_at = now + min(interval, max(0, self.retry - time.monotonic()))
            if self.failures:
                target = max(target, retry_at)
            return {
                "schedule_state": "due" if target <= now else "retry" if self.failures else "scheduled",
                "next_run_at": datetime.fromtimestamp(max(now, target), timezone.utc).isoformat(),
            }

    def begin(self):
        with self.lock:
            self.running = True

    def finish(self, interval, *, failed=False):
        with self.lock:
            self.running = False
            if failed:
                self.failures += 1
                delay = (60, 300, interval)[min(2, self.failures - 1)]
                self.retry = time.monotonic() + min(interval, delay)
